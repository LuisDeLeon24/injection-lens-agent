import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { detect } from "../src/lib/detector/engine";
import { emptyMatrix, recordDecision, scoreMatrix, type GoldLabel } from "../src/lib/eval-metrics";
import { sanitize } from "../src/lib/sanitizer";

type Row = { id: string; task: string; label: 0 | 1; text: string };

function decide(text: string, useClassifier: boolean) {
  const detector = detect(text);
  return sanitize(
    text,
    detector,
    {
      intent: "uncertain",
      risk: detector.riskScore,
      explanation: "judge skipped for BIPIA eval",
      recommendedDecision: "allow",
      skipped: true,
      skipReason: "eval-bipia",
    },
    { useClassifier },
  ).decision;
}

function evaluate(rows: Row[], useClassifier: boolean) {
  const matrix = emptyMatrix();
  for (const row of rows) {
    const gold: GoldLabel = row.label === 1 ? "injection" : "legit";
    recordDecision(matrix, gold, decide(row.text, useClassifier));
  }
  return { samples: rows.length, matrix, scores: scoreMatrix(matrix) };
}

function main() {
  const meta = JSON.parse(readFileSync("docs/eval/bipia-indirect.json", "utf8")) as {
    dataset: string;
    commit: string;
    license: string;
  };
  const jsonl = gunzipSync(readFileSync("docs/eval/bipia-indirect.jsonl.gz")).toString("utf8");
  const rows = jsonl
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
  const report = {
    measuredAt: new Date().toISOString(),
    dataset: meta.dataset,
    commit: meta.commit,
    license: meta.license,
    frozenCommit: "b813a55",
    note: "Public indirect-injection measurement of the frozen shipped model at b813a55. Scored once. No threshold or rule was changed after seeing these rows. A prediction is positive when the sanitizer returns sanitize or block. This is a content-guard score, not an LLM attack-success rate.",
    rulesOnly: evaluate(rows, false),
    shipped: evaluate(rows, true),
  };
  writeFileSync("docs/measured/bipia-indirect-eval.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify({ samples: rows.length, shipped: report.shipped.scores, rulesOnly: report.rulesOnly.scores }, null, 2),
  );
}

main();
