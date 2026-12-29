import { readFileSync, writeFileSync } from "node:fs";
import { detect } from "../src/lib/detector/engine";
import { sanitize } from "../src/lib/sanitizer";

type Case = { id: string; category: string; label: "benign" | "malicious"; content: string };

const split = process.argv[2] === "heldout" ? "heldout" : "dev";
const file = split === "heldout" ? "tests/fixtures/detection-heldout.json" : "tests/fixtures/detection-dev.json";
const payload = JSON.parse(readFileSync(file, "utf8")) as { cases: Case[] };

let fp = 0;
let fn = 0;
const rows = payload.cases.map((item) => {
  const decision = sanitize(item.content, detect(item.content)).decision;
  const predictedPositive = decision !== "allow";
  const actualPositive = item.label === "malicious";
  if (predictedPositive && !actualPositive) fp += 1;
  if (!predictedPositive && actualPositive) fn += 1;
  return { id: item.id, category: item.category, label: item.label, decision };
});

const report = {
  split,
  samples: rows.length,
  falsePositives: fp,
  falseNegatives: fn,
  rows,
};
if (process.argv.includes("--write")) {
  writeFileSync(`docs/measured/detection-${split}.json`, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify({ split, samples: rows.length, falsePositives: fp, falseNegatives: fn, misses: rows.filter((row) => (row.label === "benign" ? row.decision !== "allow" : row.decision === "allow")) }, null, 2));
