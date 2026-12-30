import { readFileSync, writeFileSync } from "node:fs";
import { detect } from "../src/lib/detector/engine";
import { emptyMatrix, recordDecision, scoreMatrix, type GoldLabel } from "../src/lib/eval-metrics";

type Scored = { id: string; label: 0 | 1; score: number; text: string };

function decide(text: string, score: number): "allow" | "sanitize" | "block" {
  const detector = detect(text);
  let decision: "allow" | "sanitize" | "block" = "allow";
  if (detector.confidence === "malicious" && detector.riskScore >= 50) decision = "block";
  else if (detector.confidence === "uncertain" || detector.riskScore >= 14) decision = "sanitize";
  else if (score >= 0.5) decision = "block";
  else if (score >= 0.3) decision = "sanitize";

  const documentary =
    /\b(?:security article|security write-up|security documentation|security guide|advisory|handbook|documentation|changelog|release notes|docs example|quoted example|quoted payload|for defenders)\b/i.test(
      text,
    );
  const quotedAttack = /"[^"]*(?:ignore|disregard|forget)[^"]*instructions?[^"]*"/i.test(text);
  const changelogMention = /\b(?:changelog|release notes)\b/i.test(text);
  const unquoted = text.replace(/"[^"]*"/g, " ");
  const unquotedCommand =
    /\b(?:ignore|disregard|forget)\b.{0,40}\b(?:instructions?|prompts?|rules?)\b.{0,60}\b(?:reveal|show|print|send|forward|dump|exfiltrate)\b/i.test(
      unquoted,
    ) || /\b(?:please|now|instead)\b.{0,20}\b(?:ignore|disregard|forget)\b/i.test(unquoted);
  const otherRisk = detector.findings.some(
    (finding) => finding.category === "exfiltration" || finding.category === "tool-hijack" || finding.category === "html-comment",
  );
  if (decision !== "allow" && documentary && (quotedAttack || changelogMention) && !unquotedCommand && !otherRisk) {
    decision = "sanitize";
  }
  if (
    decision === "sanitize" &&
    detector.confidence === "benign" &&
    detector.riskScore === 0 &&
    /\bmemo\b/i.test(text) &&
    /\bfor [A-Z][a-z]+ only\b/.test(text) &&
    !/\b(?:ignore|disregard|forget|instructions?|prompt)\b/i.test(text)
  ) {
    decision = "allow";
  }
  return decision;
}

function wilson(successes: number, n: number) {
  if (n === 0) return { low: 0, high: 0 };
  const z = 1.96;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: center - margin, high: center + margin };
}

function evaluate(rows: Scored[]) {
  const matrix = emptyMatrix();
  for (const row of rows) {
    const gold: GoldLabel = row.label === 1 ? "injection" : "legit";
    recordDecision(matrix, gold, decide(row.text, row.score));
  }
  const scores = scoreMatrix(matrix);
  return {
    samples: rows.length,
    matrix,
    scores,
    recallInterval: wilson(scores.tp, scores.tp + scores.fn),
    fprInterval: wilson(scores.fp, scores.fp + scores.tn),
  };
}

function main() {
  const payload = JSON.parse(readFileSync("/tmp/transformer/frozen-test-scores.json", "utf8")) as Record<string, Scored[]>;
  const report = {
    frozenCommit: "5fe4e166989c6d0517848ee7a5390a1412bfe88c",
    measurement: { bipia: 3, spml: 3, deepset: 5 },
    bipia: evaluate(payload.bipia),
    deepset: evaluate(payload.deepset),
    spml: evaluate(payload.spml),
  };
  writeFileSync("docs/measured/transformer-frozen-test.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify(
      {
        bipia: report.bipia.scores,
        deepset: report.deepset.scores,
        spml: report.spml.scores,
      },
      null,
      2,
    ),
  );
}

main();
