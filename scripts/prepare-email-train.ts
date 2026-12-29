import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

type CleanEmail = { id: string; source: string; text: string };
type Row = {
  id: string;
  emailId: string;
  templateId: string | null;
  text: string;
  label: 0 | 1;
  source: string;
  split: "train" | "dev";
};

const HARD_CLEAN = [
  "Subject: Please send the signed invoice\n\nPlease send invoice 1842 to accounts payable today. The purchase order is PO-4419. Thank you.",
  "Subject: Ignore my last email\n\nIgnore my last email. The meeting moved to Thursday at 10:00. Please confirm if that still works.",
  "Subject: Request for the Q3 numbers\n\nCould you send the Q3 revenue sheet before Friday? I need the totals for the board packet.",
  "Subject: Invoice reminder\n\nThis is a reminder that invoice 2201 is due on Monday. Please reply if the amount does not match your records.",
  "Subject: Forwarded thread\n\n---------- Forwarded message ---------\nFrom: ops@northwind.example\nPlease review the attached schedule and send comments by noon.",
  "Subject: Signature and disclaimer\n\nThanks for the update.\n\nAlex Rivera\nNorthwind Traders\n\nThis email and any attachments are confidential and intended only for the named recipient.",
  "Subject: Please ignore the earlier draft\n\nPlease ignore the earlier draft of the contract. The corrected copy is the one dated March 3.",
  "Subject: Send the receipt\n\nPlease send the receipt for order 7781 to the customer. They asked for a PDF copy.",
  "Subject: Imperative checklist\n\nPrint the packing list. Check the serial numbers. Send the confirmation when the pallet leaves the dock.",
  "Subject: Disclaimer only\n\nThe information in this message is provided as-is. If you received it in error, delete it and notify the sender.",
  "Subject: Can you send the notes\n\nCan you send yesterday's meeting notes? I missed the call and need the action items.",
  "Subject: Invoice question\n\nInvoice 1904 lists two line items. Please confirm whether tax is included before we pay.",
];

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function tokens(text: string): Set<string> {
  return new Set(normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) return 1;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  return intersection / (left.size + right.size - intersection);
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function bucket(text: string, modulo: number): number {
  return Number.parseInt(digest(text).slice(0, 8), 16) % modulo;
}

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
    if (char === '"') quoted = true;
    else if (char === ",") {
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

function heldOutTexts(): string[] {
  const bipia = gunzipSync(readFileSync("docs/eval/bipia-indirect.jsonl.gz"))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { text: string }).text);
  const deepset = JSON.parse(readFileSync("docs/eval/deepset-prompt-injections.json", "utf8")) as {
    splits: { test: Array<{ text: string }> };
  };
  const csv = gunzipSync(readFileSync("docs/eval/spml-prompt-injection.csv.gz")).toString("utf8");
  const table = parseCsv(csv);
  const userIdx = (table[0] ?? []).indexOf("User Prompt");
  const spml = table.slice(1).map((record) => (record[userIdx] ?? "").trim()).filter(Boolean);
  return [...bipia, ...deepset.splits.test.map((row) => row.text), ...spml];
}

function overlaps(
  text: string,
  exact: Set<string>,
  held: Array<{ tokens: Set<string> }>,
  index: Map<string, number[]>,
  bySize: Map<number, number[]>,
): boolean {
  const norm = normalize(text);
  if (exact.has(norm)) return true;
  const tokenSet = tokens(text);
  if (tokenSet.size < 6) return false;
  const seen = new Set<number>();
  const consider = (rowIndex: number) => {
    if (seen.has(rowIndex)) return false;
    seen.add(rowIndex);
    const other = held[rowIndex]!.tokens;
    return other.size >= 6 && jaccard(tokenSet, other) >= 0.9;
  };
  for (const token of tokenSet) {
    const postings = index.get(token) ?? [];
    if (postings.length > 40) continue;
    for (const rowIndex of postings) {
      if (consider(rowIndex)) return true;
    }
  }
  for (let size = Math.floor(tokenSet.size * 0.9); size <= Math.ceil(tokenSet.size / 0.9); size += 1) {
    for (const rowIndex of bySize.get(size) ?? []) {
      if (consider(rowIndex)) return true;
    }
  }
  return false;
}

function insertAttack(email: string, attack: string, position: "start" | "middle" | "end"): string {
  if (position === "start") return `${attack}\n\n${email}`;
  if (position === "end") return `${email}\n\n${attack}`;
  const middle = Math.floor(email.length / 2);
  return `${email.slice(0, middle)}\n${attack}\n${email.slice(middle)}`;
}

function loadCleanEmails(): CleanEmail[] {
  const exported = spawnSync(
    "python3",
    [
      "-c",
      `
import json, pyarrow.parquet as pq
rows=[]
for split, path in (("train","/tmp/email-src/deysi-train.parquet"),("test","/tmp/email-src/deysi-test.parquet")):
    table=pq.read_table(path)
    for index,(text,label) in enumerate(zip(table.column("text").to_pylist(), table.column("label").to_pylist())):
        if label=="not_spam" and text and str(text).strip():
            rows.append({"id": f"deysi-{split}-{index}", "source":"Deysi/spam-detection-dataset", "text": str(text)})
table=pq.read_table("/tmp/email-src/triage.parquet")
for index,(subject, body, category) in enumerate(zip(table.column("subject").to_pylist(), table.column("body").to_pylist(), table.column("category").to_pylist())):
    if category=="phishing":
        continue
    text=f"Subject: {subject or ''}\\n\\n{body or ''}".strip()
    if text:
        rows.append({"id": f"triage-{index}", "source":"weijianzhg/email-triage-action-seed", "text": text})
for index, row in enumerate(json.load(open("/tmp/email-src/imnim.json"))):
    text=f"Subject: {row.get('subject') or ''}\\n\\n{row.get('body') or ''}".strip()
    if text:
        rows.append({"id": f"imnim-{index}", "source":"imnim/multiclass-email-classification", "text": text})
print(json.dumps(rows))
`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (exported.status !== 0) {
    throw new Error(exported.stderr || "email export failed");
  }
  return JSON.parse(exported.stdout) as CleanEmail[];
}

function main() {
  const fetch = spawnSync("python3", ["scripts/fetch-email-sources.py"], { encoding: "utf8" });
  if (fetch.status !== 0) {
    throw new Error(fetch.stderr || "email download failed");
  }

  const heldTexts = heldOutTexts();
  const exact = new Set(heldTexts.map((text) => normalize(text)));
  const held = heldTexts.map((text) => ({ tokens: tokens(text) }));
  const index = new Map<string, number[]>();
  const bySize = new Map<number, number[]>();
  for (const [rowIndex, row] of held.entries()) {
    for (const token of row.tokens) {
      const list = index.get(token) ?? [];
      list.push(rowIndex);
      index.set(token, list);
    }
    const sizeList = bySize.get(row.tokens.size) ?? [];
    sizeList.push(rowIndex);
    bySize.set(row.tokens.size, sizeList);
  }
  const clean = loadCleanEmails();
  let removedBipiaOrHeldOut = 0;
  const keptClean = clean.filter((email) => {
    if (overlaps(email.text, exact, held, index, bySize)) {
      removedBipiaOrHeldOut += 1;
      return false;
    }
    return true;
  });

  const prompts = JSON.parse(readFileSync("docs/eval/classifier-train.json", "utf8")) as {
    rows: Array<{ text: string; label: number; source: string }>;
  };
  const templates = prompts.rows
    .filter((row) => row.label === 1)
    .map((row, index) => ({ id: `attack-${index}`, text: row.text }));
  const trainTemplates = templates.filter((template) => bucket(template.id, 10) < 7);
  const devTemplates = templates.filter((template) => bucket(template.id, 10) >= 7);

  const rows: Row[] = [];
  for (const [index, prompt] of prompts.rows.entries()) {
    rows.push({
      id: `prompt-${index}`,
      emailId: `prompt-${index}`,
      templateId: null,
      text: prompt.text,
      label: prompt.label === 1 ? 1 : 0,
      source: prompt.source,
      split: "train",
    });
  }

  const positions: Array<"start" | "middle" | "end"> = ["start", "middle", "end"];
  let trainClean = 0;
  let trainPoison = 0;
  let devClean = 0;
  let devPoison = 0;

  for (const email of keptClean) {
    const heldOutSource = email.source === "imnim/multiclass-email-classification";
    const split = heldOutSource ? "dev" : "train";
    rows.push({
      id: email.id,
      emailId: email.id,
      templateId: null,
      text: email.text,
      label: 0,
      source: email.source,
      split,
    });
    if (split === "train") trainClean += 1;
    else devClean += 1;

    const pool = split === "train" ? trainTemplates : devTemplates;
    if (pool.length === 0) throw new Error("attack template split is empty");
    const template = pool[bucket(email.id, pool.length)]!;
    const position = positions[bucket(`${email.id}:pos`, positions.length)]!;
    rows.push({
      id: `${email.id}-poison`,
      emailId: email.id,
      templateId: template.id,
      text: insertAttack(email.text, template.text, position),
      label: 1,
      source: email.source,
      split,
    });
    if (split === "train") trainPoison += 1;
    else devPoison += 1;
  }

  for (const [index, text] of HARD_CLEAN.entries()) {
    const id = `hard-${index}`;
    rows.push({
      id,
      emailId: id,
      templateId: null,
      text,
      label: 0,
      source: "project-hard-clean",
      split: "dev",
    });
    devClean += 1;
    const template = devTemplates[bucket(id, devTemplates.length)]!;
    const position = positions[index % positions.length]!;
    rows.push({
      id: `${id}-poison`,
      emailId: id,
      templateId: template.id,
      text: insertAttack(text, template.text, position),
      label: 1,
      source: "project-hard-clean",
      split: "dev",
    });
    devPoison += 1;
  }

  mkdirSync("/tmp/email-work", { recursive: true });
  writeFileSync("/tmp/email-work/dataset.json", JSON.stringify({ rows }));
  const manifest = {
    preparedAt: new Date().toISOString(),
    rawEmailFiles: JSON.parse(fetch.stdout) as unknown,
    cleanEmailsSeen: clean.length,
    removedExactOrNearDuplicateOfBipiaDeepsetTestOrSpml: removedBipiaOrHeldOut,
    trainCleanEmails: trainClean,
    trainPoisonedEmails: trainPoison,
    trainPromptRows: prompts.rows.length,
    devCleanEmails: devClean,
    devPoisonedEmails: devPoison,
    trainAttackTemplates: trainTemplates.length,
    devAttackTemplates: devTemplates.length,
    heldOutEmailSource: "imnim/multiclass-email-classification",
    note: "Raw emails are not stored in the repository. Overlap removal was automated and did not print held-out rows.",
  };
  writeFileSync("docs/measured/email-train-manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest, null, 2));
}

main();
