import { describe, expect, it } from "vitest";
import { persistenceMode } from "../src/lib/persist";

describe("persistence mode", () => {
  it("falls back to memory when no database env is set", () => {
    const keys = [
      "DATABASE_URL",
      "UPSTASH_REDIS_REST_URL",
      "UPSTASH_REDIS_REST_TOKEN",
      "KV_REST_API_URL",
      "KV_REST_API_TOKEN",
    ] as const;
    const snapshot = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) {
      delete process.env[key];
    }
    expect(persistenceMode()).toBe("memory");
    for (const key of keys) {
      const value = snapshot[key];
      if (value !== undefined) {
        process.env[key] = value;
      }
    }
  });
});
