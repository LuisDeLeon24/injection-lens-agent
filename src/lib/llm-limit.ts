import { RATE_LIMIT_WINDOW_MS } from "./limits";

const LLM_RATE_LIMIT_MAX = 8;

type Bucket = { count: number; resetAt: number };
const buckets = globalThis as unknown as { llmRateBuckets?: Map<string, Bucket> };

function store(): Map<string, Bucket> {
  buckets.llmRateBuckets ??= new Map();
  return buckets.llmRateBuckets;
}

export function checkLlmRateLimit(key: string): boolean {
  const now = Date.now();
  const current = store().get(key);
  if (!current || current.resetAt <= now) {
    store().set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (current.count >= LLM_RATE_LIMIT_MAX) {
    return false;
  }
  current.count += 1;
  return true;
}
