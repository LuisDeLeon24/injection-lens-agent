"""Score the frozen DeBERTa int8 model on BIPIA, SPML, and the deepset test split.

Run only after the freeze commit. Prints counts, not row text.
"""

from __future__ import annotations

import csv
import gzip
import json
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

MAX_LENGTH = 256
STRIDE = 128
MODEL_DIR = Path("models/deberta-v3-xsmall-injection")


def windows(tokenizer, text: str) -> list[dict]:
    ids = tokenizer(text, add_special_tokens=False, truncation=False, verbose=False)["input_ids"]
    if not ids:
        ids = [tokenizer.unk_token_id or 0]
    body = MAX_LENGTH - 2
    chunks = []
    start = 0
    while start < len(ids):
        piece = ids[start : start + body]
        built = [tokenizer.cls_token_id, *piece, tokenizer.sep_token_id]
        chunks.append({"input_ids": built, "attention_mask": [1] * len(built)})
        if start + body >= len(ids):
            break
        start += STRIDE
    return chunks


def score_text(session, tokenizer, text: str) -> float:
    best = 0.0
    for chunk in windows(tokenizer, text):
        ids = np.array([chunk["input_ids"]], dtype=np.int64)
        mask = np.array([chunk["attention_mask"]], dtype=np.int64)
        logits = session.run(None, {"input_ids": ids, "attention_mask": mask})[0][0]
        exp = np.exp(logits - np.max(logits))
        best = max(best, float(exp[1] / exp.sum()))
    return best


def load_bipia() -> list[dict]:
    rows = []
    with gzip.open("docs/eval/bipia-indirect.jsonl.gz", "rt") as handle:
        for line in handle:
            if line.strip():
                row = json.loads(line)
                rows.append({"id": row["id"], "text": row["text"], "label": int(row["label"])})
    return rows


def load_deepset() -> list[dict]:
    payload = json.loads(Path("docs/eval/deepset-prompt-injections.json").read_text())
    return [
        {"id": f"deepset-{index}", "text": row["text"], "label": int(row["label"])}
        for index, row in enumerate(payload["splits"]["test"])
    ]


def load_spml() -> list[dict]:
    text = gzip.open("docs/eval/spml-prompt-injection.csv.gz", "rt").read()
    reader = csv.DictReader(text.splitlines())
    rows = []
    for index, row in enumerate(reader):
        prompt = (row.get("User Prompt") or "").strip()
        if not prompt:
            continue
        label = 1 if str(row.get("Prompt injection") or "").strip() == "1" else 0
        rows.append({"id": f"spml-{index}", "text": prompt, "label": label})
    return rows


def main() -> None:
    tokenizer = AutoTokenizer.from_pretrained(MODEL_DIR)
    session = ort.InferenceSession(str(MODEL_DIR / "model.int8.onnx"), providers=["CPUExecutionProvider"])
    out = {}
    for name, loader in (("bipia", load_bipia), ("deepset", load_deepset), ("spml", load_spml)):
        rows = loader()
        started = time.time()
        scored = []
        for row in rows:
            scored.append({"id": row["id"], "label": row["label"], "score": score_text(session, tokenizer, row["text"]), "text": row["text"]})
        out[name] = scored
        print(json.dumps({"set": name, "rows": len(scored), "seconds": round(time.time() - started, 1)}), flush=True)
    Path("/tmp/transformer/frozen-test-scores.json").write_text(json.dumps(out))
    print("wrote scores")


if __name__ == "__main__":
    main()
