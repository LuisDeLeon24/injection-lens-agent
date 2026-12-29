import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";

type TrainFile = { rows: Array<{ text: string }> };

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

const csv = gunzipSync(readFileSync("docs/eval/spml-prompt-injection.csv.gz")).toString("utf8");
const table = parseCsv(csv);
const userIdx = (table[0] ?? []).indexOf("User Prompt");
if (userIdx < 0) {
  throw new Error("SPML snapshot is missing User Prompt");
}
const prompts = table
  .slice(1)
  .map((record) => (record[userIdx] ?? "").trim())
  .filter((text) => text !== "");
const train = JSON.parse(readFileSync("docs/eval/classifier-train.json", "utf8")) as TrainFile;
const trainTexts = new Set(train.rows.map((row) => row.text.trim()));
const overlap = prompts.filter((text) => trainTexts.has(text));
const report = {
  measuredAt: new Date().toISOString(),
  spmlSnapshot: "docs/eval/spml-prompt-injection.csv.gz",
  trainingFile: "docs/eval/classifier-train.json",
  spmlPrompts: prompts.length,
  trainingRows: train.rows.length,
  exactOverlap: overlap.length,
  note: "Exact string overlap between SPML user prompts and classifier training rows. This file is a measurement, not a tuning input.",
};
writeFileSync("docs/measured/spml-train-overlap.json", `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
