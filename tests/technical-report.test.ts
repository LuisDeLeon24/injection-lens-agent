import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("technical report", () => {
  it("traces headline numbers to committed measured files", () => {
    const report = readFileSync("docs/technical-report.md", "utf8");
    const spml = JSON.parse(readFileSync("docs/measured/spml-untouched-eval.json", "utf8")) as {
      shipped: { samples: number; scores: { recall: number; falsePositiveRate: number } };
    };
    const deepset = JSON.parse(readFileSync("docs/measured/classifier-eval.json", "utf8")) as {
      rulesPlusClassifier: { scores: { recall: number; falsePositiveRate: number } };
      rulesPlusJudge: { status: string };
    };
    const baseline = JSON.parse(readFileSync("docs/measured/deepset-baseline-eval.json", "utf8")) as {
      scores: { recall: number };
      trainedOnThatCorpus: boolean;
    };
    const redteam = JSON.parse(readFileSync("docs/measured/redteam-deterministic.json", "utf8")) as {
      variantCount: number;
    };

    expect(spml.shipped.samples).toBe(16011);
    expect(spml.shipped.scores.recall).toBeCloseTo(0.845, 3);
    expect(spml.shipped.scores.falsePositiveRate).toBeCloseTo(0.039, 3);
    expect(report).toContain("84.5%");
    expect(report).toContain("3.9%");
    expect(report).toContain("16,011");
    expect(report).toContain("docs/measured/spml-untouched-eval.json");
    expect(deepset.rulesPlusClassifier.scores.recall).toBeCloseTo(0.633, 3);
    expect(report).toContain("63.3%");
    expect(report).toContain("3.6%");
    expect(report).toContain("scored three times");
    expect(baseline.trainedOnThatCorpus).toBe(true);
    expect(report).toContain("98.3%");
    expect(report).toContain("trained on that corpus");
    expect(deepset.rulesPlusJudge.status).toBe("not measured");
    expect(report).toContain("not measured");
    expect(redteam.variantCount).toBe(34);
    expect(report).toContain("34-variant red team is synthetic");
    expect(report).toContain("direct injection of chatbots");
  });
});
