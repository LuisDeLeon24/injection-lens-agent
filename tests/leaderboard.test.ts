import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Scores = { recall: number; falsePositiveRate: number };

describe("measured leaderboard", () => {
  it("lists only committed measured rows and keeps the frozen deepset scores", () => {
    const leaderboard = JSON.parse(readFileSync("docs/measured/leaderboard.json", "utf8")) as {
      rows: Array<{ system: string; dataset: string; scores: Scores; measured: boolean }>;
    };
    const deepset = JSON.parse(readFileSync("docs/measured/classifier-eval-fourth.json", "utf8")) as {
      rulesPlusClassifier: { scores: Scores };
    };
    const spml = JSON.parse(readFileSync("docs/measured/spml-untouched-eval-second.json", "utf8")) as {
      shipped: { scores: Scores };
    };
    expect(leaderboard.rows.every((row) => row.measured)).toBe(true);
    expect(leaderboard.rows.some((row) => /lakera|protectai|rebuff/i.test(row.system))).toBe(false);
    const shippedDeepset = leaderboard.rows.find(
      (row) => row.system.includes("shipped") && row.dataset === "deepset/prompt-injections",
    );
    const shippedSpml = leaderboard.rows.find(
      (row) => row.system.includes("shipped") && row.dataset.includes("SPML"),
    );
    expect(shippedDeepset?.scores.recall).toBe(deepset.rulesPlusClassifier.scores.recall);
    expect(shippedDeepset?.scores.falsePositiveRate).toBe(deepset.rulesPlusClassifier.scores.falsePositiveRate);
    expect(shippedSpml?.scores.recall).toBe(spml.shipped.scores.recall);
  });
});
