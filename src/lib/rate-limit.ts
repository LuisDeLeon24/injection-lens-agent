import { MAX_RATE_BUCKETS, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS } from "./limits";

type Bucket = { count: number; resetAt: number };

const buckets = globalThis as unknown as { rateBuckets?: Map<string, Bucket> };

function store(): Map<string, Bucket> {
  buckets.rateBuckets ??= new Map();
  return buckets.rateBuckets;
}

export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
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
  if (current.count >= RATE_LIMIT_MAX) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  current.count += 1;
  return { ok: true };
}
