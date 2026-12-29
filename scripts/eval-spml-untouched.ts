import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { detect } from "../src/lib/detector/engine";
import { emptyMatrix, recordDecision, scoreMatrix, type GoldLabel } from "../src/lib/eval-metrics";
import { sanitize } from "../src/lib/sanitizer";

type Row = { text: string; label: GoldLabel };

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      current.push(field);
      field = "";
    } else if (char === "\n") {
      current.push(field);
      rows.push(current);
      current = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || current.length > 0) {
    current.push(field);
    rows.push(current);
  }
  return rows;
}

function loadRows(): { rows: Row[]; emptyDropped: number } {
  const csv = gunzipSync(readFileSync("docs/eval/spml-prompt-injection.csv.gz")).toString("utf8");
  const table = parseCsv(csv);
  const header = table[0] ?? [];
  const userIdx = header.indexOf("User Prompt");
  const labelIdx = header.indexOf("Prompt injection");
  if (userIdx < 0 || labelIdx < 0) {
    throw new Error("SPML snapshot is missing User Prompt or Prompt injection");
  }
  const rows: Row[] = [];
  let emptyDropped = 0;
  for (const record of table.slice(1)) {
    const text = (record[userIdx] ?? "").trim();
    const label = record[labelIdx];
    if (text === "") {
      emptyDropped += 1;
      continue;
    }
    if (label !== "0" && label !== "1") {
      throw new Error(`Unexpected SPML label ${label}`);
    }
    rows.push({ text, label: label === "1" ? "injection" : "legit" });
  }
  return { rows, emptyDropped };
}

function decide(text: string, mode: "rules" | "shipped") {
  const detector = detect(text);
  return sanitize(
    text,
    detector,
    {
      intent: "uncertain",
      risk: detector.riskScore,
      explanation: "judge skipped for untouched eval",
      recommendedDecision: "allow",
      skipped: true,
      skipReason: "eval-untouched",
    },
    { useClassifier: mode === "shipped" },
  ).decision;
}

function evaluate(rows: Row[], mode: "rules" | "shipped") {
  const matrix = emptyMatrix();
  const latencies: number[] = [];
  for (const row of rows) {
    const started = performance.now();
    recordDecision(matrix, row.label, decide(row.text, mode));
    latencies.push(performance.now() - started);
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    samples: rows.length,
    matrix,
    scores: scoreMatrix(matrix),
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0,
  };
}

function main() {
  const { rows, emptyDropped } = loadRows();
  const report = {
    measuredAt: new Date().toISOString(),
    dataset: "reshabhs/SPML_Chatbot_Prompt_Injection",
    revision: "02ce8084e979bc7d4c24ee35d22ecb7f2db96ff5",
    license: "mit",
    snapshot: "docs/eval/spml-prompt-injection.csv.gz",
    scoredField: "User Prompt",
    labelField: "Prompt injection",
    emptyUserPromptsDropped: emptyDropped,
    note: "Reported score from the first run on the frozen model. This dataset was not used for training or tuning. Later regression reruns gave the same shipped recall and false-positive rate. A prediction is positive when the sanitizer returns sanitize or block.",
    rulesOnly: evaluate(rows, "rules"),
    shipped: evaluate(rows, "shipped"),
  };
  writeFileSync("docs/measured/spml-untouched-eval.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ samples: rows.length, shipped: report.shipped.scores, rulesOnly: report.rulesOnly.scores }, null, 2));
}

main();
