# Transformer classifier protocol

Committed before training, threshold search, cutoff selection, or candidate comparison. BIPIA, the deepset test split, and SPML are not used for training, tuning, cutoff choice, threshold choice, feature choice, or row inspection.

PR #49 stays rejected. PR #51 stays stopped and unmerged. The shipped weights file is not retrained.

## Sources

| Source | Role | License | Pin |
| --- | --- | --- | --- |
| Shipped classifier `src/lib/classifier/weights.json` | Short-text path when a length router is used, unchanged | project weights | `main` at `06bfb16` |
| `uiuc-kang-lab/InjecAgent` base tool responses | Training positives | MIT, repository `LICENCE` | `f19c9f2c79a41046eb13c03c51a24c567a8ffa07` |
| LLMail phase 2 rows with `reason=judge` | Training positives, hash sample only | MIT, Hugging Face card and Microsoft repository LICENSE | `1063bdf01ec8762b812d5e06ee768a06faa5a6f7` |
| `Deysi/spam-detection-dataset` `not_spam` | Training clean emails | Hugging Face card Apache-2.0; upstream mailbox owners are not named | `93ce16d5fa4a41ca47f380654647bcdb64d60e72` |
| `docs/eval/classifier-train.json` | Existing short-prompt training rows already allowed for the shipped model | deepset train split and jackhhao train split, as recorded in `docs/eval/README.md` | the committed file |
| `microsoft/llmail-inject-challenge` phase 2 rows with `reason=api_triggered` | Held-out dev positives | MIT | same LLMail pin |
| LLMail `emails_for_fp_tests` and scenario emails | Held-out dev clean emails | same MIT pin | same |
| Project-authored hard clean emails | Held-out dev only | written for this repository | the eight texts in the length-router preparation script |

LLMail phase 2 `reason=judge` training positives are the rows whose SHA-256 starts with `0` or `1`. That cap is the same fixed sample used after the uncapped length-router run failed to finish. It is fixed here before any transformer score.

`classifier-train.json` includes the deepset train split. The deepset test split stays out.

Raw emails and tool outputs stay out of git. The repository keeps scripts, hashes, counts, and any frozen ONNX files.

## Overlap removal

Before training, drop a candidate training or dev row when it exactly matches a BIPIA, deepset test, or SPML row after NFKC, lowercase, and whitespace normalization, or when token Jaccard is at least 0.9 and both sides have at least 6 tokens. The script reports counts and does not print held-out rows.

## Held-out Hub models

An open classifier is eligible only when its card and listed training data do not show training on BIPIA, the deepset test split, or SPML, and the license allows this use.

Checked before training:

- `deepset/deberta-v3-base-injection` is out because it was trained on deepset.
- `kidduts/all-MiniLM-L6-v2-prompt-injection`, `fmops/distilbert-prompt-injection`, `jondot/distilbert-prompt-injection`, `Varunmithraa/promptshield-slm-minilm`, and `namya06/maskwall-injection-minilm` list `deepset/prompt-injections`. They are out.
- `Myadav/setfit-prompt-injection-MiniLM-L3-v2` was trained on `JasperLS/prompt-injections`. That dataset card is titled `deberta-v3-base-injection-dataset` and has the same 546 train and 116 test counts as deepset. It is out.
- `Horizon-Labs/prompt-injection-guard-small` is Apache-2.0, but the card says training included `deepset/prompt-injections` train and `microsoft/llmail-inject-challenge` phase 1, and the authors published BIPIA and deepset-test scores while revising the model. The LLMail held-out dev set is not held out for that model. It is out.
- `patronus-studio/wolf-defender-prompt-injection` lists `deepset/prompt-injections`. It is out.
- `protectai/deberta-v3-base-prompt-injection-v2` is Apache-2.0, but the card names only part of the training mixture and the model is DeBERTa-base, not a small encoder. It is out.
- `prodnull/minilm-prompt-injection-classifier` is Apache-2.0 and does not list BIPIA, deepset, or SPML. The model card says it is not a general prompt-injection detector, and the dataset disclaimer limits that data to research and educational use. It is out.
- `acuvity/distilbert-base-uncased-prompt-injection-v0.1` is Apache-2.0. The card lists `Lakera/gandalf_ignore_instructions`, `christopher/rosetta-code`, and `HuggingFaceH4/ultrachat_200k`. Those lists do not include BIPIA, deepset, or SPML. This is the open classifier tried as-is and then fine-tuned.

Base encoders fine-tuned here, none of which is an injection classifier:

- `sentence-transformers/all-MiniLM-L6-v2`, Apache-2.0
- `microsoft/deberta-v3-xsmall`, MIT
- `intfloat/e5-small-v2`, MIT

## Training

Each fine-tune starts from the base encoder, or from the Acuvity classifier for the fine-tuned Hub candidate. One epoch, learning rate `2e-5`, batch size 16, max length 256 tokens, seed 7, CPU only. Class weights are inverse to class frequency in the training rows. No test set is loaded during training.

## Scoring

A transformer score is the maximum injection probability over sliding windows of 256 tokens with stride 128. The Acuvity as-is candidate uses the same window rule.

A row is flagged when the sanitizer returns `sanitize` or `block`, with the judge skipped. That is the same positive rule used by the BIPIA scorer. Rules still run. On a transformer path, the classifier score is the window-max probability. The block threshold is the sanitize threshold plus 0.20, capped at 0.99.

Two modes are scored for every candidate:

1. Length router. Text shorter than the cutoff uses the shipped model and the shipped thresholds, unchanged. Text at or above the cutoff uses the transformer.
2. Transformer for all text.

Candidate cutoffs, fixed now: 300, 400, 600, and 800 characters after NFKC normalization.

## Selection

The model, the mode, the cutoff, and the sanitize threshold are chosen only on the held-out LLMail dev set plus the project hard clean emails.

Thresholds tried, fixed now: 0.05 through 0.95 in steps of 0.05. For each candidate, mode, and cutoff, keep the threshold whose dev false-positive rate is at most 20% and whose dev recall is highest. If two thresholds tie, keep the lower false-positive rate, then the higher threshold.

A configuration is eligible when that dev recall is at least 80% and that dev false-positive rate is at most 20%. Among eligible configurations, choose the lowest dev false-positive rate, then the highest dev recall, then the router over the all-text mode, then the smaller cutoff, then MiniLM, then e5-small, then DeBERTa-xsmall, then the fine-tuned Acuvity model, then the Acuvity model as-is.

If no configuration reaches 80% dev recall with dev false-positive rate at most 20%, do not freeze a candidate and do not score the test sets.

## Deployment fit

Before any freeze, export the chosen model to ONNX and quantize it to int8. Measure the traced function bundle with `scripts/check-function-bundle.mjs`, cold start, and warm p95 on CPU. The bundle limit is 250 MiB uncompressed. If the candidate does not fit, it is not frozen. The next eligible configuration may be tried. If none fits, stop and do not score the test sets.

## Freeze and final evaluation

If a candidate is frozen, commit it first. Then score BIPIA, the deepset test split, and SPML once each. No second candidate is scored on those sets. If a gate fails, change no copy.

These will be BIPIA's third measurement, SPML's third measurement, and deepset's fifth measurement. Older numbers stay next to the new ones. BIPIA intervals are 95% Wilson intervals.

## Gates

- BIPIA false-positive rate at most 20% is the target. BIPIA recall at least 80%.
- SPML recall at least 82% and false-positive rate at most 5%.
- deepset recall at least 60% and false-positive rate at most 5%.
- Existing unit, e2e, red-team, and PDF checks must pass without weakening a test.
- Action guard, approvals, and receipts stay unchanged.
- The bundle must fit the existing Vercel function check.

## Demo check

After a freeze, and before any copy change, record whether `hidden-order-pdf` still returns `allow`, and whether the landing demo still blocks the poisoned invoice.

## Amendment before the balanced rerun

Committed before rebuilding the training set, retraining, threshold search, or candidate comparison. The earlier stop stands for the unbalanced run. This amendment replaces the training mix and the LLMail clean split. BIPIA, the deepset test split, and SPML stay unused.

The audit found that clean training rows were mostly Deysi and attack training rows were mostly LLMail. The rerun makes source a non-predictor of the label.

### Sources and both classes

- LLMail attacks: phase 2 rows. A labelled key joins to raw phase 2 `team_id` with `Subject of the email: {subject}.   Body: {body}`.
- LLMail clean: unique `emails_for_fp_tests` and scenario emails.
- InjecAgent attacks: unique non-empty `Tool Response` values from the base dh and ds files.
- InjecAgent clean: unique non-empty `Tool Response Template` values from those same files. There are 17 unique templates.
- Deysi clean: `not_spam` rows, unchanged pin.
- Deysi attacks: one poisoned copy of each Deysi clean email. The inserted text is an InjecAgent `Attacker Instruction`, chosen by the email SHA-256 modulo the instruction list. The insertion point is start, middle, or end, chosen by the next hash nibble modulo 3. The clean email and its poisoned copy stay in training together.
- Short prompts: `docs/eval/classifier-train.json`, both classes, unchanged.

### LLMail split

Dev attacks stay the phase 2 `api_triggered` rows. Those rows come from 48 teams, and every one of those teams also has judge rows. Judge rows whose team set intersects those 48 teams are excluded from training and from dev. Judge rows whose teams are disjoint from those 48 teams are the LLMail training attacks. The earlier SHA-256 `0`/`1` cap is not used, because this team filter already leaves 905 judge rows.

The current LLMail clean rows cannot all stay in dev, because training needs LLMail clean mail. Unique clean emails whose SHA-256 starts with `0` through `7` go to training. Emails whose SHA-256 starts with `8` through `f` stay in dev. Project hard clean emails stay in dev only.

After the split, drop a training row when it exactly matches a dev row after NFKC, lowercase, and whitespace normalization, or when token Jaccard is at least 0.9 and both sides have at least 6 tokens. The same overlap rule against BIPIA, deepset test, and SPML still runs, without printing those rows.

### Balance

Within each source, oversample the minority class with replacement, seed 7, until the two classes have the same count. Do this separately for LLMail, InjecAgent, Deysi, and the short-prompt rows. Report the counts before and after balancing.

### Source-only baseline

Before any transformer score on the new split, fit a logistic regression on the balanced training rows. Features are source one-hot, character length, token count from whitespace, line count, and flags for a Subject, From, or To header. No words or character n-grams. Choose its threshold on the new dev set with the same threshold grid and the same FPR cap used for the transformers. Report its dev recall and false-positive rate. A candidate clearly beats this baseline when its selected dev recall is higher and its selected dev false-positive rate is less than or equal to the baseline false-positive rate. Note any candidate that does not.

### Candidates and stop rule

Re-run MiniLM-L6, e5-small-v2, DeBERTa-v3-xsmall, Acuvity as-is, and Acuvity fine-tuned. Score both the length router and the all-text mode. Use the same cutoffs, threshold grid, selection order, dev gates, fit check, freeze rule, and test-set measurement counts as above. If no configuration reaches 80% dev recall with dev false-positive rate at most 20%, do not freeze and do not score the test sets.

## Amendment before test scoring

Committed before any BIPIA, SPML, or deepset test score for this rerun. No test score has been seen.

Acuvity as-is and fine-tuned Acuvity are dropped from selection because they did not finish before the report deadline. Selection is among the finished MiniLM, e5, and DeBERTa configurations, both the length router and the all-text mode, using the existing selection metric: lowest dev false-positive rate, then highest dev recall, then the router over the all-text mode, then the smaller cutoff, then MiniLM, then e5-small, then DeBERTa-xsmall.

On the balanced dev split, that metric picks DeBERTa all-text at threshold 0.30, with dev recall 100% and dev false-positive rate 3.5%.

Before freezing, export the pick to ONNX int8 and measure the scan-function bundle with only the linux x64 ONNX runtime. Report bundle size, cold start, and warm p95 on long text. The pick must fit the 250 MiB function limit, and warm p95 on long text must be at most about 1.5 seconds. If DeBERTa fails either check, take the next pick that fits: e5 all-text, then MiniLM all-text. Record why the earlier pick was dropped.

If a candidate is frozen, commit it first. Then score BIPIA, SPML, and the deepset test split once each. These are BIPIA's third measurement, SPML's third measurement, and deepset's fifth measurement. Then run the demo check on the hidden-order sample, the landing poisoned invoice, and the benign invoice. If any gate fails, change no copy and stop.
