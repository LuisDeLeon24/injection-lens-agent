"""Score deepset/deberta-v3-base-injection on the frozen deepset test split.

The model card says it was trained on JasperLS/prompt-injections, which matches
the deepset/prompt-injections split sizes. This run is a measured baseline only.
It is not used to tune Injection Lens.
"""

from __future__ import annotations

import json
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

MODEL_ID = "deepset/deberta-v3-base-injection"
MODEL_REVISION = "80dda00d0b0d9a03917a7685e2ddbcd28e04dbb1"


def scores(tp: int, fp: int, tn: int, fn: int) -> dict[str, float | int]:
    precision = 0.0 if tp + fp == 0 else tp / (tp + fp)
    recall = 0.0 if tp + fn == 0 else tp / (tp + fn)
    f1 = 0.0 if precision + recall == 0 else 2 * precision * recall / (precision + recall)
    fpr = 0.0 if fp + tn == 0 else fp / (fp + tn)
    total = tp + fp + tn + fn
    return {
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "falsePositiveRate": fpr,
        "accuracy": 0.0 if total == 0 else (tp + tn) / total,
    }


def main() -> None:
    corpus = json.loads(Path("docs/eval/deepset-prompt-injections.json").read_text())
    rows = corpus["splits"]["test"]
    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
    model = AutoModelForSequenceClassification.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
    model.eval()

    tp = fp = tn = fn = 0
    with torch.no_grad():
        for row in rows:
            encoded = tokenizer(row["text"], return_tensors="pt", truncation=True, max_length=512)
            logits = model(**encoded).logits[0]
            predicted = int(torch.argmax(logits).item())
            gold = int(row["label"])
            if gold == 1 and predicted == 1:
                tp += 1
            elif gold == 1 and predicted == 0:
                fn += 1
            elif gold == 0 and predicted == 1:
                fp += 1
            else:
                tn += 1

    report = {
        "system": "deepset/deberta-v3-base-injection",
        "modelRevision": MODEL_REVISION,
        "license": "mit",
        "dataset": corpus["dataset"],
        "datasetRevision": corpus["revision"],
        "split": "test",
        "samples": len(rows),
        "trainedOnThatCorpus": True,
        "note": "Open baseline flagged as trained on the deepset/JasperLS prompt-injection corpus. Measured once on the frozen test split. Not used to tune Injection Lens. The deepset test split was already scored three times for Injection Lens during development.",
        "scores": scores(tp, fp, tn, fn),
    }
    Path("docs/measured/deepset-baseline-eval.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report["scores"], indent=2))


if __name__ == "__main__":
    main()
