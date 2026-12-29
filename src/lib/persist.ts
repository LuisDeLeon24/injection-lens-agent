import { sql } from "./db";
import type { ScanTrace } from "./types";

type RedisConfig = { url: string; token: string };

function redisConfig(): RedisConfig | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
  if (url === "" || token === "") {
    return null;
  }
  return { url: url.replace(/\/$/, ""), token };
}

export function persistenceMode(): "postgres" | "redis" | "memory" {
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    return "postgres";
  }
  if (redisConfig()) {
    return "redis";
  }
  return "memory";
}

async function redisCommand(command: unknown[]): Promise<unknown> {
  const config = redisConfig();
  if (!config) {
    throw new Error("Redis is not configured");
  }
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!response.ok) {
    throw new Error(`Redis HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { result?: unknown };
  return payload.result;
}

export async function persistTrace(trace: ScanTrace): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into traces (id, created_at, decision, risk_score, payload)
       values ($1, $2, $3, $4, $5::jsonb)
       on conflict (id) do update set payload = excluded.payload, decision = excluded.decision, risk_score = excluded.risk_score`,
      [trace.id, trace.createdAt, trace.decision, trace.riskScore, JSON.stringify(trace)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `trace:${trace.id}`, JSON.stringify(trace), "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadTrace(id: string): Promise<ScanTrace | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: ScanTrace | string }>(
      "select payload from traces where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as ScanTrace) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `trace:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as ScanTrace;
  }
  return null;
}
