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

The deepset test split is frozen for regression checks of the shipped model. It is not used for further tuning. That split was scored three times during development, so the shipped 63.3% recall may be somewhat optimistic. deepset has been scored seven times: three development scores of the shipped model, two regression reruns of the shipped model with the same rates, and two rejected candidates. The published shipped score is from the shipped model's run at commit `abafaa3`.

## SPML public test

[`reshabhs/SPML_Chatbot_Prompt_Injection`](https://huggingface.co/datasets/reshabhs/SPML_Chatbot_Prompt_Injection), revision `02ce8084e979bc7d4c24ee35d22ecb7f2db96ff5`, license **MIT**. The snapshot is `docs/eval/spml-prompt-injection.csv.gz`. This dataset was not used for training or tuning. Exact overlap with the classifier training rows is 0 (`docs/measured/spml-train-overlap.json`). The reported score is from the first run on the frozen model, on the `User Prompt` field. One empty user prompt was dropped. Results are in `docs/measured/spml-untouched-eval.json`. Later regression reruns gave the same recall and false-positive rate (`docs/measured/spml-regression-rerun.json`, `docs/measured/spml-regression-rerun-prc.json`). SPML has been scored five times: the shipped model's first run (published), two regression reruns of the shipped model with the same rates, and two rejected candidates.

## Indirect injection snapshot

[`microsoft/BIPIA`](https://github.com/microsoft/BIPIA) commit `a004b69ec0dd446e0afd461d98cb5e96e120a5d0`. The repository LICENSE is MIT except for the datasets named in that file. This snapshot uses only the EmailQA test contexts, which BIPIA lists as the OpenAI Evals invoices data under the MIT license, plus the MIT text attack templates. Table contexts are WikiTableQuestions under CC-BY-SA-4.0, and code contexts are Stack Exchange under CC-BY-SA-4.0. Those files were not redistributed. WebQA and summarization contexts are not redistributed by BIPIA.

`docs/eval/bipia-indirect.jsonl.gz` contains 50 clean email contexts and 50 poisoned copies. The frozen shipped model at commit `f06c17d` was scored once, and that first run is the published shipped score. Results are in `docs/measured/bipia-indirect-eval.json`. BIPIA has been scored three times: the shipped model's first run (published), and two rejected candidates. There were no regression reruns. This set was not used for training, model selection, or detector changes.

## Rejected email classifier

Four replacement attempts were rejected. The shipped model is unchanged. The published shipped scores are from its first runs.

[PR #49](https://github.com/LuisDeLeon24/injection-lens-agent/pull/49) trained a window-max classifier. On BIPIA, recall went from 88% to 0% and the false-positive rate went from 80% to 0%. On SPML, recall was 50.2% and the false-positive rate was 0%. On deepset, recall was 28.3% and the false-positive rate was 7.1%.

[PR #51](https://github.com/LuisDeLeon24/injection-lens-agent/pull/51), the length router, stopped on the dev gate. The test sets were not scored.

The first [PR #52](https://github.com/LuisDeLeon24/injection-lens-agent/pull/52) run, the transformer candidates, also stopped on the dev gate. The test sets were not scored.

The balanced rerun on PR #52 froze a DeBERTa int8 model at commit `5fe4e16` and then scored the test sets once. On BIPIA, recall was 76% (38/50) and the false-positive rate was 58% (29/50). On SPML, recall was 52.2% and the false-positive rate was 0.1%. On deepset, recall was 41.7% and the false-positive rate was 0%. That candidate was rejected on the gates.

SPML has been scored five times: the shipped model's first run (published), two regression reruns of the shipped model with the same rates, and two rejected candidates. deepset has been scored seven times: three development scores of the shipped model, two regression reruns of the shipped model with the same rates, and two rejected candidates. BIPIA has been scored three times: the shipped model's first run (published), and two rejected candidates. There were no regression reruns.

## Open spec

Version `1.0.0` JSON Schemas for policy, verdict, provenance, and receipt live in `spec/v1/`. `tests/spec.test.ts` validates the committed policy and real scan, action, and receipt outputs.

