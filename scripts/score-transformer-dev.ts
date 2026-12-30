import { readFileSync, writeFileSync } from "node:fs";
import { detect } from "../src/lib/detector/engine";
import { scoreText } from "../src/lib/classifier/model";

type Row = { id: string; text: string; label: 0 | 1; source: string; split: "train" | "dev" };

function lengthOf(text: string): number {
  return text.normalize("NFKC").length;
}

const detectorCache = new Map<string, ReturnType<typeof detect>>();

function detectorFor(text: string) {
  const cached = detectorCache.get(text);
  if (cached) return cached;
  const detector = detect(text);
  detectorCache.set(text, detector);
  return detector;
}

function decide(text: string, score: number, sanitizeThreshold: number, blockThreshold: number): "allow" | "sanitize" | "block" {
  const detector = detectorFor(text);
  let decision: "allow" | "sanitize" | "block" = "allow";
  if (detector.confidence === "malicious" && detector.riskScore >= 50) decision = "block";
  else if (detector.confidence === "uncertain" || detector.riskScore >= 14) decision = "sanitize";
  else if (score >= blockThreshold) decision = "block";
  else if (score >= sanitizeThreshold) decision = "sanitize";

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

function flagged(decision: "allow" | "sanitize" | "block"): boolean {
  return decision !== "allow";
}

function metrics(rows: Array<{ label: 0 | 1; hit: boolean }>) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const row of rows) {
    if (row.label === 1 && row.hit) tp += 1;
    else if (row.label === 1) fn += 1;
    else if (row.hit) fp += 1;
    else tn += 1;
  }
  return {
    recall: tp + fn === 0 ? 0 : tp / (tp + fn),
    fpr: fp + tn === 0 ? 0 : fp / (fp + tn),
    tp,
    fp,
    tn,
    fn,
  };
}

function main() {
  const datasetPath = process.env.TRANSFORMER_DATASET || "/tmp/transformer/balanced-dataset.json";
  const dataset = JSON.parse(readFileSync(datasetPath, "utf8")) as { rows: Row[] };
  const dev = dataset.rows.filter((row) => row.split === "dev");
  const shipped = dev.map((row) => {
    const scored = scoreText(row.text);
    const decision = decide(row.text, scored.score, scored.sanitizeThreshold, scored.blockThreshold);
    return { id: row.id, label: row.label, length: lengthOf(row.text), decision, hit: flagged(decision) };
  });
  const shippedById = new Map(shipped.map((row) => [row.id, row]));
  const shippedMetrics = metrics(shipped.map((row) => ({ label: row.label, hit: row.hit })));

  const scorePath = process.argv[2];
  if (!scorePath) {
    const report = { shippedDev: shippedMetrics, devRows: dev.length };
    writeFileSync("docs/measured/transformer-dev-shipped.json", `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const scores = JSON.parse(readFileSync(scorePath, "utf8")) as { scores: Record<string, Record<string, number>> };
  const thresholds = Array.from({ length: 19 }, (_, index) => Number((0.05 * (index + 1)).toFixed(2)));
  const cutoffs = [300, 400, 600, 800];
  const candidates = [];

  for (const [modelId, modelScores] of Object.entries(scores.scores)) {
    const scored = dev.map((row) => {
      const score = modelScores[row.id];
      if (typeof score !== "number") throw new Error(`missing score for ${row.id}`);
      return { row, score, length: lengthOf(row.text) };
    });

    for (const threshold of thresholds) {
      const block = Math.min(0.99, threshold + 0.2);
      const allText = scored.map((item) => ({
        label: item.row.label,
        hit: flagged(decide(item.row.text, item.score, threshold, block)),
      }));
      candidates.push({
        modelId,
        mode: "all-text",
        cutoff: null,
        threshold,
        dev: metrics(allText),
      });
    }

    for (const cutoff of cutoffs) {
      for (const threshold of thresholds) {
        const block = Math.min(0.99, threshold + 0.2);
        const routed = scored.map((item) => {
          if (item.length < cutoff) {
            const base = shippedById.get(item.row.id)!;
            return { label: item.row.label, hit: base.hit };
          }
          return {
            label: item.row.label,
            hit: flagged(decide(item.row.text, item.score, threshold, block)),
          };
        });
        candidates.push({
          modelId,
          mode: "router",
          cutoff,
          threshold,
          dev: metrics(routed),
        });
      }
    }
  }

  const bestByConfig = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    const key = `${candidate.modelId}|${candidate.mode}|${candidate.cutoff ?? "all"}`;
    const current = bestByConfig.get(key);
    const candidateFits = candidate.dev.fpr <= 0.2;
    const currentFits = current ? current.dev.fpr <= 0.2 : false;
    const better =
      !current ||
      (candidateFits && !currentFits) ||
      (candidateFits &&
        currentFits &&
        (candidate.dev.recall > current.dev.recall ||
          (candidate.dev.recall === current.dev.recall && candidate.dev.fpr < current.dev.fpr) ||
          (candidate.dev.recall === current.dev.recall &&
            candidate.dev.fpr === current.dev.fpr &&
            candidate.threshold > current.threshold))) ||
      (!candidateFits &&
        !currentFits &&
        (candidate.dev.fpr < current.dev.fpr ||
          (candidate.dev.fpr === current.dev.fpr && candidate.dev.recall > current.dev.recall)));
    if (better) bestByConfig.set(key, candidate);
  }

  const previous = (() => {
    try {
      return JSON.parse(readFileSync("docs/measured/transformer-balanced-dev.json", "utf8")) as {
        configurations?: Array<(typeof candidates)[number]>;
      };
    } catch {
      return { configurations: [] };
    }
  })();
  const incomingIds = new Set([...bestByConfig.values()].map((row) => row.modelId));
  const kept = (previous.configurations ?? []).filter((row) => !incomingIds.has(row.modelId));
  const table = [...kept, ...bestByConfig.values()].sort(
    (left, right) => left.modelId.localeCompare(right.modelId) || String(left.cutoff).localeCompare(String(right.cutoff)),
  );
  const eligible = table.filter((row) => row.dev.recall >= 0.8 && row.dev.fpr <= 0.2);
  const report = {
    selectedAt: new Date().toISOString(),
    shippedDev: shippedMetrics,
    configurations: table,
    eligible,
    chosen: null,
    stop: eligible.length === 0,
  };
  writeFileSync("docs/measured/transformer-balanced-dev.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ shippedDev: shippedMetrics, eligible: eligible.length, stop: report.stop, best: table.slice().sort((a, b) => b.dev.recall - a.dev.recall).slice(0, 8) }, null, 2));
}

main();
