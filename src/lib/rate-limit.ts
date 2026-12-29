import { MAX_RATE_BUCKETS, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS } from "./limits";

type Bucket = { count: number; resetAt: number };

const buckets = globalThis as unknown as { rateBuckets?: Map<string, Bucket> };

function store(): Map<string, Bucket> {
  buckets.rateBuckets ??= new Map();
  return buckets.rateBuckets;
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
}

export function checkRateLimit(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  if (store().size > MAX_RATE_BUCKETS) {
    for (const [bucketKey, bucket] of store()) {
      if (bucket.resetAt <= now) {
        store().delete(bucketKey);
      }
    }
  }
  const current = store().get(key);
  if (!current || current.resetAt <= now) {
    store().set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { ok: true };
  }
  if (current.count >= rateLimitMax()) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  current.count += 1;
  return { ok: true };
}
