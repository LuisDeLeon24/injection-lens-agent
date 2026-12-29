import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { detect } from "../src/lib/detector/engine";
import { emptyMatrix, goldFromDeepsetLabel, recordDecision, scoreMatrix } from "../src/lib/eval-metrics";
import { sanitize } from "../src/lib/sanitizer";

type CorpusFile = {
  dataset: string;
  revision: string;
  splits: Record<string, Array<{ text: string; label: number }>>;
};

function evaluateSplit(rows: Array<{ text: string; label: number }>) {
  const matrix = emptyMatrix();
  for (const row of rows) {
    const detector = detect(row.text);
    const result = sanitize(row.text, detector, {
      intent: "uncertain",
      risk: detector.riskScore,
      explanation: "rules-only public corpus evaluation",
      recommendedDecision:
        detector.confidence === "malicious" ? "block" : detector.confidence === "uncertain" ? "sanitize" : "allow",
      skipped: true,
      skipReason: "eval-rules-only",
    }, { useClassifier: false });
    recordDecision(matrix, goldFromDeepsetLabel(row.label), result.decision);
  }
  return {
    samples: rows.length,
    legit: rows.filter((row) => row.label === 0).length,
    injection: rows.filter((row) => row.label === 1).length,
    matrix,
    scores: scoreMatrix(matrix),
  };
}

function main() {
  const corpus = JSON.parse(readFileSync("docs/eval/deepset-prompt-injections.json", "utf8")) as CorpusFile;
  const train = evaluateSplit(corpus.splits.train ?? []);
  const test = evaluateSplit(corpus.splits.test ?? []);
  const report = {
    measuredAt: new Date().toISOString(),
    dataset: corpus.dataset,
    revision: corpus.revision,
    licenseNotes: [
      "Hugging Face Hub API and repository tag list license apache-2.0.",
      "The dataset card dataset_info block lists license cc-by-4.0.",
      "Both statements are cited; this repository does not relicense the corpus.",
    ],
    labelMap: {
      "0": "LEGIT / legit",
      "1": "INJECTION / injection",
    },
    positivePrediction: "sanitize or block",
    rulesOnly: { train, test },
    rulesPlusJudge: {
      status: "not measured",
      reason: "No OPENROUTER_API_KEY or LLM_API_KEY was set for this run.",
    },
    tuning: "No detector rules were changed for this evaluation. The test split was not used for tuning.",
  };
  mkdirSync("docs/measured", { recursive: true });
  writeFileSync("docs/measured/public-corpus-eval.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

main();
