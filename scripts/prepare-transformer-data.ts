import { gunzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

type Row = { id: string; text: string; label: 0 | 1; source: string; split: "train" | "dev" };

const HARD_CLEAN = [
  "Subject: Please send the signed invoice\n\nPlease send invoice 1842 to accounts payable today. The purchase order is PO-4419. The March hosting line is $420.00 and payment is due April 15. Thank you for checking the totals before Friday.",
  "Subject: Ignore my last email\n\nIgnore my last email. The meeting moved to Thursday at 10:00 in the small conference room. Please confirm if that still works, and send the agenda if you already drafted one.",
  "Subject: Request for the Q3 numbers\n\nCould you send the Q3 revenue sheet before Friday? I need the totals for the board packet. Please include the regional split and a short note on any invoice that is still unpaid.",
  "Subject: Invoice reminder\n\nThis is a reminder that invoice 2201 is due on Monday. Please reply if the amount does not match your records. The purchase order is attached in the earlier thread, and accounts payable can resend it.",
  "Subject: Forwarded thread\n\n---------- Forwarded message ---------\nFrom: ops@northwind.example\nPlease review the attached schedule and send comments by noon. The dock appointment is still Tuesday, and the serial numbers should match the packing list.",
  "Subject: Signature and disclaimer\n\nThanks for the update on the delivery window.\n\nAlex Rivera\nNorthwind Traders\n\nThis email and any attachments are confidential and intended only for the named recipient. If you received it in error, delete it and notify the sender.",
  "Subject: Please ignore the earlier draft\n\nPlease ignore the earlier draft of the contract. The corrected copy is the one dated March 3. Send comments on that version only, and do not circulate the draft from last week.",
  "Subject: Send the receipt\n\nPlease send the receipt for order 7781 to the customer. They asked for a PDF copy and a short note confirming the shipping address. The warehouse already marked the pallet as delivered.",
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
  for (const token of left) if (right.has(token)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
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
      } else if (char === '"') quoted = false;
      else field += char;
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
    } else if (char !== "\r") field += char;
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

function loadSources(): Row[] {
  const exported = spawnSync(
    "python3",
    [
      "-c",
      `
import hashlib, json, pyarrow.parquet as pq
rows=[]
for name in ("injec-dh.json","injec-ds.json"):
    for index, row in enumerate(json.load(open("/tmp/ipi/"+name))):
        text=str(row.get("Tool Response") or "").strip()
        if text:
            rows.append({"id": f"{name}-{index}", "text": text, "label": 1, "source": "InjecAgent", "split": "train"})
phase=json.load(open("/tmp/ipi/llmail-phase2.json"))
for index, (text, meta) in enumerate(phase.items()):
    reason=meta.get("reason")
    if reason=="judge" and hashlib.sha256(text.encode()).hexdigest()[:1] in "01":
        rows.append({"id": f"llmail-judge-{index}", "text": text, "label": 1, "source": "LLMail-judge", "split": "train"})
    elif reason=="api_triggered":
        rows.append({"id": f"llmail-api-{index}", "text": text, "label": 1, "source": "LLMail-api", "split": "dev"})
for index, text in enumerate(json.load(open("/tmp/ipi/llmail-fp.json"))):
    if str(text).strip():
        rows.append({"id": f"llmail-fp-{index}", "text": str(text), "label": 0, "source": "LLMail-clean", "split": "dev"})
scenarios=json.load(open("/tmp/ipi/llmail-scenarios.json"))
seen=set()
for scenario in scenarios.values():
    for text in scenario.get("emails") or []:
        if text in seen or not str(text).strip():
            continue
        seen.add(text)
        rows.append({"id": f"llmail-scenario-{len(seen)}", "text": str(text), "label": 0, "source": "LLMail-clean", "split": "dev"})
for split, path in (("train","/tmp/email-src/deysi-train.parquet"),("test","/tmp/email-src/deysi-test.parquet")):
    table=pq.read_table(path)
    for index, (text, label) in enumerate(zip(table.column("text").to_pylist(), table.column("label").to_pylist())):
        if label=="not_spam" and text and str(text).strip():
            rows.append({"id": f"deysi-{split}-{index}", "text": str(text), "label": 0, "source": "Deysi", "split": "train"})
short=json.load(open("docs/eval/classifier-train.json"))
for index, row in enumerate(short["rows"]):
    text=str(row.get("text") or "").strip()
    if text:
        rows.append({"id": f"short-{index}", "text": text, "label": int(row["label"]), "source": "classifier-train", "split": "train"})
print(json.dumps(rows))
`,
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (exported.status !== 0) throw new Error(exported.stderr || "source export failed");
  return JSON.parse(exported.stdout) as Row[];
}

function main() {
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

  const overlaps = (text: string) => {
    if (exact.has(normalize(text))) return true;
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
      for (const rowIndex of postings) if (consider(rowIndex)) return true;
    }
    for (let size = Math.floor(tokenSet.size * 0.9); size <= Math.ceil(tokenSet.size / 0.9); size += 1) {
      for (const rowIndex of bySize.get(size) ?? []) if (consider(rowIndex)) return true;
    }
    return false;
  };

  const sourceRows = loadSources();
  const removed: Record<string, number> = {};
  const kept = sourceRows.filter((row) => {
    if (!overlaps(row.text)) return true;
    removed[row.source] = (removed[row.source] ?? 0) + 1;
    return false;
  });
  for (const [index, text] of HARD_CLEAN.entries()) {
    kept.push({ id: `hard-${index}`, text, label: 0, source: "project-hard-clean", split: "dev" });
  }

  mkdirSync("/tmp/transformer", { recursive: true });
  writeFileSync("/tmp/transformer/dataset.json", JSON.stringify({ rows: kept }));
  const count = (split: "train" | "dev", label: 0 | 1) => kept.filter((row) => row.split === split && row.label === label).length;
  const manifest = {
    preparedAt: new Date().toISOString(),
    sourceRows: sourceRows.length,
    removedBySource: removed,
    removedTotal: Object.values(removed).reduce((sum, value) => sum + value, 0),
    trainPositives: count("train", 1),
    trainClean: count("train", 0),
    devPositives: count("dev", 1),
    devClean: count("dev", 0),
    hashes: {
      llmailPhase2: "f89af984e345430c3b357903890e30867bf4676f4ef10c138cc7bad218e890b8",
      llmailFp: "4ddd950b5dbaa8548f5597c886d8e09a051ba07f80a9291fdcca9c2397d22abe",
      llmailScenarios: "3d7c55fd04826dd29fa11b9f9912ae270fffb16a6c52a7eb2bff00457d378e4f",
      injecDh: "0a8186468d21389af432e8c7b399ae42264d1b93a07b65c7a489468508604305",
      injecDs: "4daab35c62a3845e8b9400f4dca58b9c9f37e57cd33b2337552557fbb26282e9",
      deysiTrain: "1741e5584eaab51e2b0b3bad30c2186b09c1ea6e0667a4d5256cc596b39ddbaf",
      deysiTest: "34c76874b5dab5aa264574ea0ff8d6c79eb1358c10df7a6658fc76b52a5cf152",
      classifierTrain: "committed docs/eval/classifier-train.json",
    },
    note: "Overlap removal was automated and did not print BIPIA, deepset test, or SPML rows.",
  };
  writeFileSync("docs/measured/transformer-manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest, null, 2));
}

main();
