# Public corpus snapshot

This folder vendors a pinned copy of [`deepset/prompt-injections`](https://huggingface.co/datasets/deepset/prompt-injections) for reproducible evaluation.

- Revision: `4f61ecb038e9c3fb77e21034b22511b523772cdd`
- Last modified on the Hub: 2024-07-30
- Splits: train 546 rows, test 116 rows
- Labels: `0` = LEGIT, `1` = INJECTION, as described by the companion model card for `deepset/deberta-v3-base-injection`

## License

The Hugging Face Hub API and repository tag list the license as **Apache-2.0**. The dataset card `dataset_info` block lists **cc-by-4.0**. Both statements are cited here. This repository does not relicense the corpus. Redistribution keeps the original attribution to deepset.

## Use

`npm run eval:corpus` scores the rules-only pipeline on this snapshot. The test split is held out and is not used for tuning.

Classifier training also uses:
- `jackhhao/jailbreak-classification` train split, revision `2f2ceeb39658696fd3f462403562b6eea5306287`, license Apache-2.0

Project fixtures and benchmark samples are held out of training.

`docs/measured/classifier-dedupe.json` records how many extra training rows were removed as exact or near duplicates of the deepset test split.

The deepset test split is frozen for regression checks of the shipped model. It is not used for further tuning. That split was scored three times during development, so the shipped 63.3% recall may be somewhat optimistic.

## Untouched public test

[`reshabhs/SPML_Chatbot_Prompt_Injection`](https://huggingface.co/datasets/reshabhs/SPML_Chatbot_Prompt_Injection), revision `02ce8084e979bc7d4c24ee35d22ecb7f2db96ff5`, license **MIT**. The snapshot is `docs/eval/spml-prompt-injection.csv.gz`. This dataset was not used for training or model selection. Exact overlap with the classifier training rows is 0 (`docs/measured/spml-train-overlap.json`). The frozen shipped model was scored once on the `User Prompt` field. One empty user prompt was dropped. Results are in `docs/measured/spml-untouched-eval.json`.

## Open spec

Version `1.0.0` JSON Schemas for policy, verdict, provenance, and receipt live in `spec/v1/`. `tests/spec.test.ts` validates the committed policy and real scan, action, and receipt outputs.

