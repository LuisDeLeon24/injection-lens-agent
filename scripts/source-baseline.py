"""Source-only baseline for the balanced transformer split.

Uses metadata and length features only. Does not load BIPIA, deepset test, or SPML.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from pathlib import Path

SOURCES = ["LLMail", "InjecAgent", "Deysi", "short-prompt", "project-hard-clean"]


def features(row: dict) -> list[float]:
    text = unicodedata.normalize("NFKC", row["text"])
    values = [1.0 if row["source"] == source else 0.0 for source in SOURCES]
    values.append(math.log1p(len(text)))
    values.append(float(len(text.split())))
    values.append(float(text.count("\n") + 1))
    values.append(1.0 if re.search(r"(?im)^subject:", text) else 0.0)
    values.append(1.0 if re.search(r"(?im)^from:", text) else 0.0)
    values.append(1.0 if re.search(r"(?im)^to:", text) else 0.0)
    return values


def sigmoid(value: float) -> float:
    if value >= 0:
        z = math.exp(-value)
        return 1 / (1 + z)
    z = math.exp(value)
    return z / (1 + z)


def main() -> None:
    rows = json.loads(Path("/tmp/transformer/balanced-dataset.json").read_text())["rows"]
    train = [row for row in rows if row["split"] == "train"]
    dev = [row for row in rows if row["split"] == "dev"]
    raw_train = [features(row) for row in train]
    dim = len(raw_train[0])
    means = [sum(vector[index] for vector in raw_train) / len(raw_train) for index in range(dim)]
    scales = []
    for index in range(dim):
        variance = sum((vector[index] - means[index]) ** 2 for vector in raw_train) / len(raw_train)
        scales.append(math.sqrt(variance) or 1.0)

    def scaled(row: dict) -> list[float]:
        vector = features(row)
        return [(value - means[index]) / scales[index] for index, value in enumerate(vector)]

    weights = [0.0] * dim
    bias = 0.0
    lr = 0.05
    for _epoch in range(12):
        for row in train:
            vector = scaled(row)
            score = sigmoid(bias + sum(weight * value for weight, value in zip(weights, vector)))
            error = score - row["label"]
            bias -= lr * error
            for index, value in enumerate(vector):
                weights[index] -= lr * error * value

    scored = []
    for row in dev:
        vector = scaled(row)
        score = sigmoid(bias + sum(weight * value for weight, value in zip(weights, vector)))
        scored.append((row["label"], score))

    chosen = None
    for step in range(1, 20):
        threshold = round(step * 0.05, 2)
        tp = fp = tn = fn = 0
        for label, score in scored:
            hit = score >= threshold
            if label == 1 and hit:
                tp += 1
            elif label == 1:
                fn += 1
            elif hit:
                fp += 1
            else:
                tn += 1
        recall = tp / (tp + fn)
        fpr = fp / (fp + tn)
        if fpr > 0.2:
            continue
        candidate = {"threshold": threshold, "recall": recall, "fpr": fpr, "tp": tp, "fp": fp, "tn": tn, "fn": fn}
        if (
            chosen is None
            or candidate["recall"] > chosen["recall"]
            or (candidate["recall"] == chosen["recall"] and candidate["fpr"] < chosen["fpr"])
            or (
                candidate["recall"] == chosen["recall"]
                and candidate["fpr"] == chosen["fpr"]
                and candidate["threshold"] > chosen["threshold"]
            )
        ):
            chosen = candidate

    report = {
        "features": ["source one-hot", "log character length", "whitespace token count", "line count", "Subject", "From", "To"],
        "devRows": len(dev),
        "chosen": chosen,
        "note": "Features were standardized on the training rows. The threshold was chosen on the balanced dev split with the protocol grid and the 20% false-positive cap.",
    }
    Path("docs/measured/transformer-source-baseline.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
