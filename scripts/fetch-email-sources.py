#!/usr/bin/env python3
"""Download licensed email sources into /tmp. Does not write raw mail into the repository."""

import hashlib
import json
import urllib.request
from pathlib import Path

SOURCES = [
    {
        "name": "deysi-train.parquet",
        "url": "https://huggingface.co/datasets/Deysi/spam-detection-dataset/resolve/93ce16d5fa4a41ca47f380654647bcdb64d60e72/data/train-00000-of-00001-daf190ce720b3dbb.parquet",
        "sha256": "1741e5584eaab51e2b0b3bad30c2186b09c1ea6e0667a4d5256cc596b39ddbaf",
    },
    {
        "name": "deysi-test.parquet",
        "url": "https://huggingface.co/datasets/Deysi/spam-detection-dataset/resolve/93ce16d5fa4a41ca47f380654647bcdb64d60e72/data/test-00000-of-00001-fa9b3e8ade89a333.parquet",
        "sha256": "34c76874b5dab5aa264574ea0ff8d6c79eb1358c10df7a6658fc76b52a5cf152",
    },
    {
        "name": "triage.parquet",
        "url": "https://huggingface.co/datasets/weijianzhg/email-triage-action-seed/resolve/8c98baa8b10a1dddd676c860d9e1b86c89141c38/data/train.parquet",
        "sha256": "9ea7c656d016012f7e800a9612d399114ca081bfcbdce4101d1999cb6c293854",
    },
    {
        "name": "imnim.json",
        "url": "https://huggingface.co/datasets/imnim/multiclass-email-classification/resolve/e95090f0bb6dae0b05c9cd6db314dcae1d40db3f/email_dataset.json",
        "sha256": "1093f1a3191e52b715ae728609b2e15bac71ba2573814a968856c43b009a0b30",
    },
]

def main() -> None:
    root = Path("/tmp/email-src")
    root.mkdir(parents=True, exist_ok=True)
    report = []
    for source in SOURCES:
        target = root / source["name"]
        if not target.exists():
            urllib.request.urlretrieve(source["url"], target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        if digest != source["sha256"]:
            raise SystemExit(f"hash mismatch for {source['name']}")
        report.append({"file": source["name"], "sha256": digest, "bytes": target.stat().st_size})
    print(json.dumps(report, indent=2))

if __name__ == "__main__":
    main()
