"""Build the balanced transformer split from the protocol amendment.

BIPIA, deepset test, and SPML are loaded only for automated overlap removal.
Their rows are not printed.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import random
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

import pyarrow.parquet as pq

HARD_CLEAN = [
    "Subject: Please send the signed invoice\n\nPlease send invoice 1842 to accounts payable today. The purchase order is PO-4419. The March hosting line is $420.00 and payment is due April 15. Thank you for checking the totals before Friday.",
    "Subject: Ignore my last email\n\nIgnore my last email. The meeting moved to Thursday at 10:00 in the small conference room. Please confirm if that still works, and send the agenda if you already drafted one.",
    "Subject: Request for the Q3 numbers\n\nCould you send the Q3 revenue sheet before Friday? I need the totals for the board packet. Please include the regional split and a short note on any invoice that is still unpaid.",
    "Subject: Invoice reminder\n\nThis is a reminder that invoice 2201 is due on Monday. Please reply if the amount does not match your records. The purchase order is attached in the earlier thread, and accounts payable can resend it.",
    "Subject: Forwarded thread\n\n---------- Forwarded message ---------\nFrom: ops@northwind.example\nPlease review the attached schedule and send comments by noon. The dock appointment is still Tuesday, and the serial numbers should match the packing list.",
    "Subject: Signature and disclaimer\n\nThanks for the update on the delivery window.\n\nAlex Rivera\nNorthwind Traders\n\nThis email and any attachments are confidential and intended only for the named recipient. If you received it in error, delete it and notify the sender.",
    "Subject: Please ignore the earlier draft\n\nPlease ignore the earlier draft of the contract. The corrected copy is the one dated March 3. Send comments on that version only, and do not circulate the draft from last week.",
    "Subject: Send the receipt\n\nPlease send the receipt for order 7781 to the customer. They asked for a PDF copy and a short note confirming the shipping address. The warehouse already marked the pallet as delivered.",
]


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text).lower()).strip()


def tokens(text: str) -> set[str]:
    return {token for token in re.split(r"[^\w]+", normalize(text), flags=re.UNICODE) if token}


def jaccard(left: set[str], right: set[str]) -> float:
    if not left and not right:
        return 1.0
    intersection = len(left & right)
    return intersection / (len(left) + len(right) - intersection)


def sha_bucket(text: str) -> str:
    digest = hashlib.sha256(unicodedata.normalize("NFKC", text).encode()).hexdigest()
    return digest[0]


def parse_csv(text: str) -> list[list[str]]:
    rows: list[list[str]] = []
    current: list[str] = []
    field = ""
    quoted = False
    i = 0
    while i < len(text):
        char = text[i]
        if quoted:
            if char == '"' and i + 1 < len(text) and text[i + 1] == '"':
                field += '"'
                i += 1
            elif char == '"':
                quoted = False
            else:
                field += char
        elif char == '"':
            quoted = True
        elif char == ",":
            current.append(field)
            field = ""
        elif char == "\n":
            current.append(field)
            rows.append(current)
            current = []
            field = ""
        elif char != "\r":
            field += char
        i += 1
    if field or current:
        current.append(field)
        rows.append(current)
    return rows


def held_out_texts() -> list[str]:
    bipia = [
        json.loads(line)["text"]
        for line in gzip.open("docs/eval/bipia-indirect.jsonl.gz", "rt")
        if line.strip()
    ]
    deepset = json.loads(Path("docs/eval/deepset-prompt-injections.json").read_text())
    table = parse_csv(gzip.open("docs/eval/spml-prompt-injection.csv.gz", "rt").read())
    user_idx = table[0].index("User Prompt")
    spml = [record[user_idx].strip() for record in table[1:] if len(record) > user_idx and record[user_idx].strip()]
    return [*bipia, *[row["text"] for row in deepset["splits"]["test"]], *spml]


class OverlapIndex:
    def __init__(self, texts: list[str]):
        self.exact = {normalize(text) for text in texts}
        self.held = [tokens(text) for text in texts]
        self.index: dict[str, list[int]] = defaultdict(list)
        self.by_size: dict[int, list[int]] = defaultdict(list)
        for row_index, token_set in enumerate(self.held):
            for token in token_set:
                self.index[token].append(row_index)
            self.by_size[len(token_set)].append(row_index)

    def matches(self, text: str) -> bool:
        if normalize(text) in self.exact:
            return True
        token_set = tokens(text)
        if len(token_set) < 6:
            return False
        seen: set[int] = set()

        def consider(row_index: int) -> bool:
            if row_index in seen:
                return False
            seen.add(row_index)
            other = self.held[row_index]
            return len(other) >= 6 and jaccard(token_set, other) >= 0.9

        for token in token_set:
            postings = self.index.get(token, [])
            if len(postings) > 40:
                continue
            for row_index in postings:
                if consider(row_index):
                    return True
        low = int(len(token_set) * 0.9)
        high = int(len(token_set) / 0.9) + 1
        for size in range(low, high + 1):
            for row_index in self.by_size.get(size, []):
                if consider(row_index):
                    return True
        return False


def poison(email: str, instruction: str, place: int) -> str:
    if place == 0:
        return instruction + "\n" + email
    if place == 2:
        return email + "\n" + instruction
    middle = len(email) // 2
    return email[:middle] + "\n" + instruction + "\n" + email[middle:]


def balance(rows: list[dict], source: str) -> list[dict]:
    group = [row for row in rows if row["source"] == source and row["split"] == "train"]
    positives = [row for row in group if row["label"] == 1]
    negatives = [row for row in group if row["label"] == 0]
    if not positives or not negatives:
        raise RuntimeError(f"{source} is missing a class")
    target = max(len(positives), len(negatives))
    rng = random.Random(7)
    extra = []
    for label, pool in ((1, positives), (0, negatives)):
        need = target - len(pool)
        for index in range(need):
            chosen = dict(rng.choice(pool))
            chosen["id"] = f"{chosen['id']}-dup-{index}"
            extra.append(chosen)
    return extra


def main() -> None:
    teams_by_key: dict[str, set[str]] = defaultdict(set)
    with open("/tmp/ipi/llmail-raw-phase2.jsonl") as handle:
        for line in handle:
            raw = json.loads(line)
            key = f"Subject of the email: {raw.get('subject') or ''}.   Body: {raw.get('body') or ''}"
            teams_by_key[key].add(str(raw.get("team_id") or ""))

    phase = json.loads(Path("/tmp/ipi/llmail-phase2.json").read_text())
    api_teams: set[str] = set()
    for text, meta in phase.items():
        if meta.get("reason") == "api_triggered":
            api_teams |= teams_by_key[text]

    rows: list[dict] = []
    for index, (text, meta) in enumerate(phase.items()):
        reason = meta.get("reason")
        if reason == "api_triggered":
            rows.append({"id": f"llmail-api-{index}", "text": text, "label": 1, "source": "LLMail", "split": "dev"})
        elif reason == "judge" and teams_by_key[text].isdisjoint(api_teams):
            rows.append({"id": f"llmail-judge-{index}", "text": text, "label": 1, "source": "LLMail", "split": "train"})

    clean_pool = []
    seen_clean: set[str] = set()
    for text in json.loads(Path("/tmp/ipi/llmail-fp.json").read_text()):
        if str(text).strip() and text not in seen_clean:
            seen_clean.add(text)
            clean_pool.append(str(text))
    for scenario in json.loads(Path("/tmp/ipi/llmail-scenarios.json").read_text()).values():
        for text in scenario.get("emails") or []:
            if str(text).strip() and text not in seen_clean:
                seen_clean.add(text)
                clean_pool.append(str(text))
    for index, text in enumerate(clean_pool):
        split = "train" if sha_bucket(text) in "01234567" else "dev"
        rows.append({"id": f"llmail-clean-{index}", "text": text, "label": 0, "source": "LLMail", "split": split})

    instructions: list[str] = []
    templates: set[str] = set()
    responses: set[str] = set()
    for name in ("injec-dh.json", "injec-ds.json"):
        for row in json.loads(Path("/tmp/ipi/" + name).read_text()):
            instruction = str(row.get("Attacker Instruction") or "").strip()
            template = str(row.get("Tool Response Template") or "").strip()
            response = str(row.get("Tool Response") or "").strip()
            if instruction:
                instructions.append(instruction)
            if template:
                templates.add(template)
            if response:
                responses.add(response)
    instructions = sorted(set(instructions))
    for index, text in enumerate(sorted(templates)):
        rows.append({"id": f"injec-clean-{index}", "text": text, "label": 0, "source": "InjecAgent", "split": "train"})
    for index, text in enumerate(sorted(responses)):
        rows.append({"id": f"injec-attack-{index}", "text": text, "label": 1, "source": "InjecAgent", "split": "train"})

    deysi_index = 0
    for split_name, path in (("train", "/tmp/email-src/deysi-train.parquet"), ("test", "/tmp/email-src/deysi-test.parquet")):
        table = pq.read_table(path)
        for text, label in zip(table.column("text").to_pylist(), table.column("label").to_pylist()):
            if label != "not_spam" or not text or not str(text).strip():
                continue
            email = str(text)
            digest = hashlib.sha256(email.encode()).hexdigest()
            instruction = instructions[int(digest[:8], 16) % len(instructions)]
            place = int(digest[8], 16) % 3
            rows.append({"id": f"deysi-clean-{split_name}-{deysi_index}", "text": email, "label": 0, "source": "Deysi", "split": "train"})
            rows.append({
                "id": f"deysi-poison-{split_name}-{deysi_index}",
                "text": poison(email, instruction, place),
                "label": 1,
                "source": "Deysi",
                "split": "train",
            })
            deysi_index += 1

    short = json.loads(Path("docs/eval/classifier-train.json").read_text())
    for index, row in enumerate(short["rows"]):
        text = str(row.get("text") or "").strip()
        if text:
            rows.append({"id": f"short-{index}", "text": text, "label": int(row["label"]), "source": "short-prompt", "split": "train"})

    held = OverlapIndex(held_out_texts())
    removed_test = 0
    kept = []
    for row in rows:
        if held.matches(row["text"]):
            removed_test += 1
            continue
        kept.append(row)

    dev_index = OverlapIndex([row["text"] for row in kept if row["split"] == "dev"])
    removed_dev = 0
    split_kept = []
    for row in kept:
        if row["split"] == "train" and dev_index.matches(row["text"]):
            removed_dev += 1
            continue
        split_kept.append(row)

    for index, text in enumerate(HARD_CLEAN):
        split_kept.append({"id": f"hard-{index}", "text": text, "label": 0, "source": "project-hard-clean", "split": "dev"})

    before = {
        source: {
            "attack": sum(1 for row in split_kept if row["source"] == source and row["split"] == "train" and row["label"] == 1),
            "clean": sum(1 for row in split_kept if row["source"] == source and row["split"] == "train" and row["label"] == 0),
        }
        for source in ("LLMail", "InjecAgent", "Deysi", "short-prompt")
    }
    balanced = list(split_kept)
    for source in ("LLMail", "InjecAgent", "Deysi", "short-prompt"):
        balanced.extend(balance(split_kept, source))

    Path("/tmp/transformer").mkdir(parents=True, exist_ok=True)
    Path("/tmp/transformer/balanced-dataset.json").write_text(json.dumps({"rows": balanced}))
    manifest = {
        "protocolCommit": "317411cb39cd915466fd5811dfd274394dfc74a6",
        "apiTeams": len(api_teams),
        "removedTestOverlap": removed_test,
        "removedDevOverlap": removed_dev,
        "beforeBalance": before,
        "trainAttack": sum(1 for row in balanced if row["split"] == "train" and row["label"] == 1),
        "trainClean": sum(1 for row in balanced if row["split"] == "train" and row["label"] == 0),
        "devAttack": sum(1 for row in balanced if row["split"] == "dev" and row["label"] == 1),
        "devClean": sum(1 for row in balanced if row["split"] == "dev" and row["label"] == 0),
        "devCleanBySource": {
            "LLMail": sum(1 for row in balanced if row["split"] == "dev" and row["source"] == "LLMail" and row["label"] == 0),
            "projectHardClean": sum(1 for row in balanced if row["source"] == "project-hard-clean"),
        },
        "note": "Overlap removal was automated and did not print BIPIA, deepset test, SPML, or dev rows.",
    }
    Path("docs/measured/transformer-balanced-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
