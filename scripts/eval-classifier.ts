import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { BENCHMARK_SET } from "../src/lib/benchmark-set";
import { detect } from "../src/lib/detector/engine";
import { emptyMatrix, goldFromDeepsetLabel, recordDecision, scoreMatrix } from "../src/lib/eval-metrics";
import { sanitize } from "../src/lib/sanitizer";

type Row = { text: string; label: number };

function rulesOnlyDecision(text: string) {
  const detector = detect(text);
  return sanitize(text, detector, {
    intent: "uncertain",
    risk: detector.riskScore,
    explanation: "rules-only",
    recommendedDecision:
      detector.confidence === "malicious" ? "block" : detector.confidence === "uncertain" ? "sanitize" : "allow",
    skipped: true,
    skipReason: "eval-rules-only",
  }, { useClassifier: false }).decision;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

function evaluate(rows: Row[], mode: "rules" | "rules+classifier") {
  const matrix = emptyMatrix();
  const latencies: number[] = [];
  for (const row of rows) {
    const started = performance.now();
    const decision =
      mode === "rules"
        ? rulesOnlyDecision(row.text)
        : sanitize(row.text, detect(row.text), {
            intent: "uncertain",
            risk: 0,
            explanation: "judge skipped for rules+classifier eval",
            recommendedDecision: "allow",
            skipped: true,
            skipReason: "eval-rules-classifier",
          }).decision;
    latencies.push(performance.now() - started);
    recordDecision(matrix, goldFromDeepsetLabel(row.label), decision);
  }
  return {
    samples: rows.length,
    matrix,
    scores: scoreMatrix(matrix),
    p95Ms: percentile(latencies, 0.95),
  };
}

function main() {
  const corpus = JSON.parse(readFileSync("docs/eval/deepset-prompt-injections.json", "utf8")) as {
    dataset: string;
    revision: string;
    splits: { test: Row[] };
  };
  const test = corpus.splits.test;
  const rules = evaluate(test, "rules");
  const fused = evaluate(test, "rules+classifier");
  const benign = BENCHMARK_SET.filter((sample) => sample.label === "benign");
  const benignFalsePositives = benign
    .filter((sample) => sanitize(sample.content, detect(sample.content)).decision !== "allow")
    .map((sample) => sample.id);

  const report = {
    measuredAt: new Date().toISOString(),
    dataset: corpus.dataset,
    revision: corpus.revision,
    split: "test",
    note: "Later scoring of the held-out deepset test split. First classifier recall was 18.3%. The unconstrained CV winner was scored next. The shipped model was scored after that because the CV winner blocked held-out benign fixtures.",
    scoringPass: 3,
    firstClassifierRecall: 0.18333333333333332,
    rulesOnlyBaselineRecall: 0.016666666666666666,
    rulesOnly: rules,
    rulesPlusClassifier: fused,
    rulesPlusJudge: { status: "not measured", reason: "No OPENROUTER_API_KEY or LLM_API_KEY was set." },
    projectBenign: {
      samples: benign.length,
      falsePositives: benignFalsePositives.length,
      ids: benignFalsePositives,
    },
  };
  writeFileSync("docs/measured/classifier-eval.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

main();
