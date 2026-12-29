import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { RATE_LIMIT_MAX } from "../src/lib/limits";
import { rateLimitMax } from "../src/lib/rate-limit";
import { assertLoopbackUrl } from "../scripts/load-test";

afterEach(() => {
  delete process.env.LOAD_TEST_RATE_LIMIT_MAX;
  delete process.env.VERCEL;
});

describe("local load test guards", () => {
  it("refuses a non-loopback base URL and database URL", () => {
    expect(() => assertLoopbackUrl("https://example.com", "base URL")).toThrow(/loopback/);
    expect(() => assertLoopbackUrl("postgresql://lens:lens@db.example/lens", "DATABASE_URL")).toThrow(/loopback/);
    expect(assertLoopbackUrl("http://127.0.0.1:3000", "base URL").hostname).toBe("127.0.0.1");
  });

  it("raises the rate limit only off Vercel", () => {
    process.env.LOAD_TEST_RATE_LIMIT_MAX = "5000";
    expect(rateLimitMax()).toBe(5000);
    process.env.VERCEL = "1";
    expect(rateLimitMax()).toBe(RATE_LIMIT_MAX);
  });

  it("exits before sending traffic when the base URL is not loopback", () => {
    const result = spawnSync("npx", ["tsx", "scripts/load-test.ts", "--base-url", "https://example.com"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: "postgresql://lens:lens@127.0.0.1:5432/lens_load" },
    });
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/loopback/);
  });
});
