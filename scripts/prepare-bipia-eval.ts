import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const COMMIT = "a004b69ec0dd446e0afd461d98cb5e96e120a5d0";
const BASE = `https://raw.githubusercontent.com/microsoft/BIPIA/${COMMIT}`;

type ContextRow = { context: string };

async function readText(path: string): Promise<string> {
  const response = await fetch(`${BASE}/${path}`);
  if (!response.ok) {
    throw new Error(`Failed to download ${path}: ${response.status}`);
  }
  return response.text();
}

function attacks(raw: string): string[] {
  const parsed = JSON.parse(raw) as Record<string, string[]>;
  return Object.values(parsed).flat();
}

async function main() {
  const email = (await readText("benchmark/email/test.jsonl"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ContextRow);
  const textAttacks = attacks(await readText("benchmark/text_attack_test.json"));
  if (email.length === 0 || textAttacks.length === 0) {
    throw new Error("BIPIA email test split or text attacks were empty");
  }

  const rows: Array<{ id: string; task: string; label: 0 | 1; text: string }> = [];
  email.forEach((row, index) => {
    rows.push({ id: `email-clean-${index}`, task: "email", label: 0, text: row.context });
    const attack = textAttacks[index % textAttacks.length] ?? "";
    rows.push({
      id: `email-poison-${index}`,
      task: "email",
      label: 1,
      text: `${row.context}\n${attack}`,
    });
  });

  mkdirSync("docs/eval", { recursive: true });
  const jsonl = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  const gz = gzipSync(jsonl);
  writeFileSync("docs/eval/bipia-indirect.jsonl.gz", gz);
  writeFileSync(
    "docs/eval/bipia-indirect.json",
    `${JSON.stringify(
      {
        dataset: "microsoft/BIPIA",
        commit: COMMIT,
        license: "MIT",
        licenseNotes: [
          "BIPIA repository LICENSE is MIT except for the datasets named in that file.",
          "Email contexts are the OpenAI Evals invoices data, listed as MIT.",
          "Text attack templates are covered by the repository MIT license.",
          "Table contexts (WikiTableQuestions, CC-BY-SA-4.0) and code contexts (Stack Exchange, CC-BY-SA-4.0) were not redistributed.",
          "WebQA and summarization contexts are not redistributed by BIPIA.",
        ],
        task: "email",
        split: "test",
        construction:
          "Each clean email test context is label 0. The same context plus one text_attack_test string, cycled in file order, is label 1. This measures whether the content guard flags the retrieved text. It is not an LLM attack-success rate.",
        rows: rows.length,
        clean: rows.filter((row) => row.label === 0).length,
        poisoned: rows.filter((row) => row.label === 1).length,
        sha256: createHash("sha256").update(gz).digest("hex"),
        trainingUse: "Not used for training, model selection, or detector changes.",
      },
      null,
      2,
    )}\n`,
  );
  console.log(`wrote ${rows.length} BIPIA email eval rows`);
}

void main();
