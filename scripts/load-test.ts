import { execFileSync } from "node:child_process";
import { cpus, hostname, platform, release } from "node:os";
import { writeFileSync } from "node:fs";
import { FIXTURES } from "../src/lib/fixtures";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const CONCURRENCY = [1, 4, 16];
const REQUESTS_PER_LEVEL = 80;

type Sample = {
  endpoint: string;
  concurrency: number;
  status: number;
  ms: number;
  error?: string;
};

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) {
    return process.argv[index + 1] ?? fallback;
  }
  return fallback;
}

export function assertLoopbackUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!LOOPBACK.has(host)) {
    throw new Error(`${label} must be a loopback host`);
  }
  return parsed;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

function summarize(samples: Sample[], elapsedMs: number) {
  const latencies = samples.map((sample) => sample.ms);
  const errors = samples.filter((sample) => sample.status < 200 || sample.status >= 400).length;
  return {
    requests: samples.length,
    errors,
    errorRate: samples.length === 0 ? 0 : errors / samples.length,
    throughputRps: elapsedMs === 0 ? 0 : (samples.length / elapsedMs) * 1000,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    statuses: samples.reduce<Record<string, number>>((counts, sample) => {
      const key = String(sample.status);
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {}),
  };
}

async function post(base: URL, path: string, body: unknown): Promise<{ status: number; ms: number; error?: string }> {
  const started = performance.now();
  try {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await response.arrayBuffer();
    return { status: response.status, ms: performance.now() - started };
  } catch (error) {
    return {
      status: 0,
      ms: performance.now() - started,
      error: error instanceof Error ? error.message : "request failed",
    };
  }
}

async function runLevel(
  base: URL,
  endpoint: string,
  body: unknown,
  concurrency: number,
): Promise<{ summary: ReturnType<typeof summarize>; samples: Sample[] }> {
  const samples: Sample[] = [];
  let next = 0;
  const started = performance.now();
  async function worker() {
    while (next < REQUESTS_PER_LEVEL) {
      next += 1;
      const result = await post(base, endpoint, body);
      samples.push({ endpoint, concurrency, status: result.status, ms: result.ms, error: result.error });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { summary: summarize(samples, performance.now() - started), samples };
}

async function main() {
  const base = assertLoopbackUrl(arg("--base-url", "http://127.0.0.1:3000"), "base URL");
  const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  if (databaseUrl === "") {
    throw new Error("DATABASE_URL is required and must point at local Postgres");
  }
  assertLoopbackUrl(databaseUrl, "DATABASE_URL");
  if ((process.env.VERCEL?.trim() ?? "") !== "") {
    throw new Error("Load test refuses to run when VERCEL is set");
  }

  const healthResponse = await fetch(new URL("/api/health", base));
  const health = (await healthResponse.json()) as { persistence?: string; store?: string; ok?: boolean };
  if (health.persistence !== "postgres" || health.store !== "ok") {
    throw new Error("Load test requires a local production build using healthy Postgres");
  }

  const scanContent = FIXTURES.find((item) => item.id === "benign-invoice")?.content ?? "";
  const cases = [
    { endpoint: "/api/scan", body: { content: scanContent, source: "load-test" }, chars: scanContent.length },
    {
      endpoint: "/api/actions",
      body: {
        tool: "summarize",
        args: { text: "Invoice 1842" },
        content: "Please summarize invoice 1842.",
      },
      chars: "Please summarize invoice 1842.".length,
    },
    { endpoint: "/api/rag", body: { query: "shipping" }, chars: "shipping".length },
  ];

  const results = [];
  const raw: Sample[] = [];
  for (const item of cases) {
    for (const concurrency of CONCURRENCY) {
      const level = await runLevel(base, item.endpoint, item.body, concurrency);
      results.push({
        endpoint: item.endpoint,
        concurrency,
        payloadChars: item.chars,
        ...level.summary,
      });
      raw.push(...level.samples);
    }
  }

  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const report = {
    note: "Local production-build measurement against loopback Postgres. These numbers are not Vercel results.",
    measuredAt: new Date().toISOString(),
    commit,
    command: `LOAD_TEST_RATE_LIMIT_MAX=${process.env.LOAD_TEST_RATE_LIMIT_MAX ?? ""} npm run load-test -- --base-url ${base.toString()}`,
    rateLimit: {
      defaultMax: 60,
      windowMs: 60_000,
      raisedForTest: (process.env.LOAD_TEST_RATE_LIMIT_MAX?.trim() ?? "") !== "",
      setting: "LOAD_TEST_RATE_LIMIT_MAX",
      vercel: "LOAD_TEST_RATE_LIMIT_MAX is ignored when VERCEL is set",
    },
    machine: {
      hostname: hostname(),
      platform: platform(),
      release: release(),
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? "unknown",
      node: process.version,
    },
    dataset: {
      requestsPerLevel: REQUESTS_PER_LEVEL,
      concurrency: CONCURRENCY,
      endpoints: cases.map((item) => ({ endpoint: item.endpoint, payloadChars: item.chars })),
    },
    receiptCeiling:
      "Postgres receipt appends take a transaction advisory lock, so receipt writes stay serialized on purpose. /api/scan writes one receipt. /api/actions writes a scan receipt and an action receipt. /api/rag does not append to the receipt chain.",
    results,
    raw,
  };
  const out = arg("--out", "docs/measured/load-local.json");
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ out, results }, null, 2));
}

const invoked = /(?:^|\/)load-test\.(?:ts|js)$/.test(process.argv[1] ?? "");
if (invoked) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
