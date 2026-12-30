"""Fine-tune one protocol candidate and score the held-out dev rows.

Training rows and dev rows come from /tmp/transformer/dataset.json.
BIPIA, deepset test, and SPML are not loaded.
"""

from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

import torch
from torch.utils.data import DataLoader, Dataset
from transformers import AutoModelForSequenceClassification, AutoTokenizer

MAX_LENGTH = 256
STRIDE = 128
BATCH = 16
SEED = 7


class TextRows(Dataset):
    def __init__(self, rows: list[dict], tokenizer):
        self.rows = rows
        self.tokenizer = tokenizer

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, index: int) -> dict:
        row = self.rows[index]
        encoded = self.tokenizer(
            row["text"],
            truncation=True,
            max_length=MAX_LENGTH,
            padding=False,
        )
        item = {key: torch.tensor(value) for key, value in encoded.items()}
        item["labels"] = torch.tensor(row["label"], dtype=torch.long)
        return item


def load_rows() -> tuple[list[dict], list[dict]]:
    dataset = Path("/tmp/transformer/balanced-dataset.json")
    if not dataset.exists():
        dataset = Path("/tmp/transformer/dataset.json")
    payload = json.loads(dataset.read_text())
    rows = payload["rows"]
    train = [row for row in rows if row["split"] == "train"]
    dev = [row for row in rows if row["split"] == "dev"]
    return train, dev


def windows(tokenizer, text: str) -> list[dict]:
    encoded = tokenizer(text, add_special_tokens=False, truncation=False, verbose=False)
    ids = encoded["input_ids"]
    if not ids:
        ids = [tokenizer.unk_token_id or 0]
    special = tokenizer.num_special_tokens_to_add(pair=False)
    body = MAX_LENGTH - special
    cls_id = tokenizer.cls_token_id
    sep_id = tokenizer.sep_token_id
    if cls_id is None or sep_id is None or special != 2:
        raise RuntimeError("expected a CLS/SEP tokenizer")
    chunks = []
    start = 0
    while start < len(ids):
        piece = ids[start : start + body]
        built_ids = [cls_id, *piece, sep_id]
        chunks.append({"input_ids": built_ids, "attention_mask": [1] * len(built_ids)})
        if start + body >= len(ids):
            break
        start += STRIDE
    return chunks


@torch.no_grad()
def score_rows(model, tokenizer, rows: list[dict], positive_index: int) -> dict[str, float]:
    model.eval()
    scores: dict[str, float] = {}
    for row in rows:
        best = 0.0
        batch_ids = []
        batch_mask = []
        for chunk in windows(tokenizer, row["text"]):
            batch_ids.append(chunk["input_ids"])
            batch_mask.append(chunk["attention_mask"])
            if len(batch_ids) == BATCH:
                best = max(best, batch_prob(model, tokenizer, batch_ids, batch_mask, positive_index))
                batch_ids, batch_mask = [], []
        if batch_ids:
            best = max(best, batch_prob(model, tokenizer, batch_ids, batch_mask, positive_index))
        scores[row["id"]] = best
    return scores


def batch_prob(model, tokenizer, batch_ids, batch_mask, positive_index: int) -> float:
    batch_prob.pad_id = tokenizer.pad_token_id or 0
    width = max(len(ids) for ids in batch_ids)
    pad = batch_prob.pad_id
    input_ids = torch.tensor([ids + [pad] * (width - len(ids)) for ids in batch_ids])
    attention = torch.tensor([mask + [0] * (width - len(mask)) for mask in batch_mask])
    logits = model(input_ids=input_ids, attention_mask=attention).logits
    probs = torch.softmax(logits, dim=-1)[:, positive_index]
    return float(probs.max().item())


def train(model, tokenizer, rows: list[dict]) -> None:
    positives = sum(row["label"] == 1 for row in rows)
    negatives = len(rows) - positives
    weights = torch.tensor(
        [len(rows) / (2 * max(negatives, 1)), len(rows) / (2 * max(positives, 1))],
        dtype=torch.float,
    )
    def collate(batch: list[dict]) -> dict:
        labels = torch.stack([item.pop("labels") for item in batch])
        padded = tokenizer.pad(batch, padding=True, return_tensors="pt")
        padded["labels"] = labels
        return padded

    loader = DataLoader(TextRows(rows, tokenizer), batch_size=BATCH, shuffle=True, collate_fn=collate)
    optimizer = torch.optim.AdamW(model.parameters(), lr=2e-5)
    loss_fn = torch.nn.CrossEntropyLoss(weight=weights)
    model.train()
    started = time.time()
    for step, batch in enumerate(loader, start=1):
        labels = batch.pop("labels")
        logits = model(**batch).logits
        loss = loss_fn(logits, labels)
        loss.backward()
        optimizer.step()
        optimizer.zero_grad()
        if step == 1 or step % 50 == 0:
            print(json.dumps({"step": step, "steps": len(loader), "loss": float(loss.item()), "seconds": round(time.time() - started, 1)}), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--train", action="store_true")
    parser.add_argument("--positive-index", type=int, default=1)
    args = parser.parse_args()

    random.seed(SEED)
    torch.manual_seed(SEED)
    torch.set_num_threads(4)

    train_rows, dev_rows = load_rows()
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForSequenceClassification.from_pretrained(args.model, num_labels=2, dtype=torch.float32)
    if args.train:
        train(model, tokenizer, train_rows)
        out = Path("/tmp/transformer/models") / args.name
        out.mkdir(parents=True, exist_ok=True)
        model.save_pretrained(out)
        tokenizer.save_pretrained(out)

    started = time.time()
    scores = score_rows(model, tokenizer, dev_rows, args.positive_index)
    path = Path("/tmp/transformer") / f"{args.name}-dev-scores.json"
    path.write_text(json.dumps({"id": args.name, "scores": {args.name: scores}, "scoreSeconds": round(time.time() - started, 1)}))
    print(json.dumps({"name": args.name, "devRows": len(dev_rows), "scoreSeconds": round(time.time() - started, 1), "path": str(path)}))


if __name__ == "__main__":
    main()
