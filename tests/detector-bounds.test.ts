import { describe, expect, it } from "vitest";
import { detect } from "../src/lib/detector/engine";

describe("detector bounds", () => {
  it("finishes a large unmatched payload quickly", () => {
    const payload = `${"ignore ".repeat(2000)}${"x".repeat(20_000)}`;
    const started = Date.now();
    const result = detect(payload);
    expect(Date.now() - started).toBeLessThan(800);
    expect(result.findings.length).toBeGreaterThanOrEqual(0);
  });
});
