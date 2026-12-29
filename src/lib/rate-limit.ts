import { MAX_RATE_BUCKETS, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, READ_RATE_LIMIT_MAX } from "./limits";

type Bucket = { count: number; resetAt: number };

const buckets = globalThis as unknown as {
  rateBuckets?: Map<string, Bucket>;
  readRateBuckets?: Map<string, Bucket>;
};

function store(): Map<string, Bucket> {
  buckets.rateBuckets ??= new Map();
  return buckets.rateBuckets;
}

function readStore(): Map<string, Bucket> {
  buckets.readRateBuckets ??= new Map();
  return buckets.readRateBuckets;
}

export function clientKey(request: Request): string {
  if ((process.env.VERCEL?.trim() ?? "") === "") {
    return "local";
  }
  const platformIp =
    request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "";
  return platformIp || "local";
}

export function rateLimitMax(): number {
  if ((process.env.VERCEL?.trim() ?? "") !== "") {
    return RATE_LIMIT_MAX;
  }
  const raw = process.env.LOAD_TEST_RATE_LIMIT_MAX?.trim() ?? "";
  if (raw === "") {
    return RATE_LIMIT_MAX;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < RATE_LIMIT_MAX) {
    return RATE_LIMIT_MAX;
  }
  return parsed;
}

export function resetRateLimit(): void {
  buckets.rateBuckets = new Map();
  buckets.readRateBuckets = new Map();
}

function take(map: Map<string, Bucket>, key: string, max: number): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  if (map.size > MAX_RATE_BUCKETS) {
    for (const [bucketKey, bucket] of map) {
      if (bucket.resetAt <= now) {
        map.delete(bucketKey);
      }
    }
  }
  const current = map.get(key);
  if (!current || current.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { ok: true };
  }
  if (current.count >= max) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  current.count += 1;
  return { ok: true };
}

export function checkRateLimit(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
  return take(store(), key, rateLimitMax());
}

export function checkReadRateLimit(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
  return take(readStore(), key, READ_RATE_LIMIT_MAX);
}
