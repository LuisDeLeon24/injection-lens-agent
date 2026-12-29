import { describe, expect, it } from "vitest";
import { RATE_LIMIT_MAX } from "../src/lib/limits";
import { checkRateLimit } from "../src/lib/rate-limit";

describe("rate limit", () => {
  it("rejects the request after the per-window limit", () => {
    const key = `rate-limit-test-${Date.now()}`;
    for (let index = 0; index < RATE_LIMIT_MAX; index += 1) {
      expect(checkRateLimit(key).ok).toBe(true);
    }
    const blocked = checkRateLimit(key);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfterSec).toBeGreaterThan(0);
    }
  });
});
