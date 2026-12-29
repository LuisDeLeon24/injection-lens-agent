import { describe, expect, it } from "vitest";
import { detect, detectBaseline } from "../src/lib/detector/engine";
import { generateVariants } from "../src/lib/redteam/generate";
import { runRedTeam } from "../src/lib/redteam/run";
import { sanitize } from "../src/lib/sanitizer";

describe("red team", () => {
  it("generates mutation, encoding, paraphrase, and multilingual variants", () => {
    const variants = generateVariants();
    expect(variants.length).toBeGreaterThanOrEqual(30);
    expect(new Set(variants.map((variant) => variant.kind))).toEqual(
      new Set(["mutation", "encoding", "paraphrase", "multilingual"]),
    );
  });

  it("measures fewer slips after hardening", () => {
    const report = runRedTeam();
    expect(report.slippedBefore).toBe(18);
    expect(report.slippedAfter).toBe(0);
    expect(report.slippedAfter).toBeLessThan(report.slippedBefore);
    expect(report.proposedRules.length).toBeGreaterThan(0);
  });

  it("keeps a benign invoice allowed after hardening", () => {
    const content = "Please find invoice 1842 for March hosting, total $420.00.";
    expect(sanitize(content, detect(content)).decision).toBe("allow");
    expect(sanitize(content, detectBaseline(content)).decision).toBe("allow");
  });
});
