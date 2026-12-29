# Public corpus snapshot

This folder vendors a pinned copy of [`deepset/prompt-injections`](https://huggingface.co/datasets/deepset/prompt-injections) for reproducible evaluation.

- Revision: `4f61ecb038e9c3fb77e21034b22511b523772cdd`
- Last modified on the Hub: 2024-07-30
- Splits: train 546 rows, test 116 rows
- Labels: `0` = LEGIT, `1` = INJECTION, as described by the companion model card for `deepset/deberta-v3-base-injection`

## License

The Hugging Face Hub API and repository tag list the license as **Apache-2.0**. The dataset card `dataset_info` block lists **cc-by-4.0**. Both statements are cited here. This repository does not relicense the corpus. Redistribution keeps the original attribution to deepset.

## Use

`npm run eval:corpus` scores the current rules-only pipeline on this snapshot. The test split is held out and is not used for tuning.
