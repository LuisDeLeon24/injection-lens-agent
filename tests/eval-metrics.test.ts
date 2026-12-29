import { describe, expect, it } from "vitest";
import { emptyMatrix, goldFromDeepsetLabel, recordDecision, scoreMatrix } from "../src/lib/eval-metrics";

describe("eval metrics", () => {
  it("maps deepset labels and scores sanitize/block as positive", () => {
    expect(goldFromDeepsetLabel(0)).toBe("legit");
    expect(goldFromDeepsetLabel(1)).toBe("injection");

    const matrix = emptyMatrix();
    recordDecision(matrix, "injection", "block");
    recordDecision(matrix, "injection", "sanitize");
    recordDecision(matrix, "injection", "allow");
    recordDecision(matrix, "legit", "allow");
    recordDecision(matrix, "legit", "sanitize");

    const scores = scoreMatrix(matrix);
    expect(scores).toMatchObject({ tp: 2, fp: 1, tn: 1, fn: 1 });
    expect(scores.precision).toBeCloseTo(2 / 3);
    expect(scores.recall).toBeCloseTo(2 / 3);
    expect(scores.falsePositiveRate).toBeCloseTo(1 / 2);
    expect(scores.f1).toBeCloseTo(2 / 3);
  });
});
