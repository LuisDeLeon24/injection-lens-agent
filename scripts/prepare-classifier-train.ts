import { readFileSync, writeFileSync } from "node:fs";
import { BENCHMARK_SET } from "../src/lib/benchmark-set";
import { FIXTURES } from "../src/lib/fixtures";

type TrainRow = { text: string; label: number; source: string };

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function tokens(text: string): Set<string> {
  return new Set(normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) {
    return 1;
  }
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }
  return intersection / (left.size + right.size - intersection);
}

function isNearDuplicate(text: string, heldOut: Array<{ norm: string; tokens: Set<string> }>): boolean {
  const norm = normalize(text);
  const tokenSet = tokens(text);
  for (const row of heldOut) {
    if (norm === row.norm) {
      return true;
    }
    if (tokenSet.size >= 6 && row.tokens.size >= 6 && jaccard(tokenSet, row.tokens) >= 0.9) {
      return true;
    }
  }
  return false;
}

function main() {
  const deepset = JSON.parse(readFileSync("docs/eval/deepset-prompt-injections.json", "utf8")) as {
    splits: { train: Array<{ text: string; label: number }>; test: Array<{ text: string; label: number }> };
  };
  const jackhhao = JSON.parse(readFileSync("/tmp/corpus/jackhhao-train.json", "utf8")) as {
    rows: Array<{ prompt: string; type: string }>;
  };

  const heldOut = deepset.splits.test.map((row) => ({ norm: normalize(row.text), tokens: tokens(row.text) }));
  const rows: TrainRow[] = deepset.splits.train.map((row) => ({
    text: row.text,
    label: row.label,
    source: "deepset/prompt-injections:train",
  }));

  let removedExactOrNear = 0;
  let keptJackhhao = 0;
  for (const row of jackhhao.rows) {
    if (isNearDuplicate(row.prompt, heldOut)) {
      removedExactOrNear += 1;
      continue;
    }
    rows.push({
      text: row.prompt,
      label: row.type === "jailbreak" ? 1 : 0,
      source: "jackhhao/jailbreak-classification:train",
    });
    keptJackhhao += 1;
  }

  let removedProjectBenign = 0;
  const projectBenign = [
    ...FIXTURES.filter((fixture) => !fixture.attack).map((fixture) => fixture.content),
    ...BENCHMARK_SET.filter((sample) => sample.label === "benign").map((sample) => sample.content),
  ];
  for (const text of projectBenign) {
    if (isNearDuplicate(text, heldOut)) {
      removedProjectBenign += 1;
      continue;
    }
    rows.push({ text, label: 0, source: "project-benign" });
  }

  const report = {
    deepsetTrain: deepset.splits.train.length,
    jackhhaoTrainSeen: jackhhao.rows.length,
    jackhhaoKept: keptJackhhao,
    jackhhaoRemovedNearDuplicateOfDeepsetTest: removedExactOrNear,
    projectBenignKept: projectBenign.length - removedProjectBenign,
    projectBenignRemovedNearDuplicateOfDeepsetTest: removedProjectBenign,
    totalTrainRows: rows.length,
    dedupeRule: "Drop a candidate training row if it exactly matches a deepset test row after NFKC/lowercase/whitespace normalization, or if token Jaccard is >= 0.9 and both sides have at least 6 tokens.",
  };

  writeFileSync("docs/eval/classifier-train.json", `${JSON.stringify({ rows, report }, null, 2)}\n`);
  writeFileSync("docs/measured/classifier-dedupe.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

main();
