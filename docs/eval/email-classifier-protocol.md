# Email classifier protocol

Committed before any training, threshold search, or candidate comparison. BIPIA, the deepset test split, and SPML are not used for training, tuning, feature choice, threshold choice, debugging, or row inspection.

## Cause check already run

The current shipped model was scored on non-BIPIA clean emails only. Aggregates are in `docs/measured/email-fpr-cause.json`. No BIPIA row was read for that check.

## Data sources

| Source | Role | License recorded from | Revision |
| --- | --- | --- | --- |
| `Deysi/spam-detection-dataset` `not_spam` rows | Training clean emails | Hugging Face dataset card: Apache-2.0. The card does not name the upstream mailbox owners. | `93ce16d5fa4a41ca47f380654647bcdb64d60e72` |
| `weijianzhg/email-triage-action-seed`, categories other than `phishing` | Training clean emails | Hugging Face dataset card: Apache-2.0. The card says the rows are synthetic and contain no human email. | `8c98baa8b10a1dddd676c860d9e1b86c89141c38` |
| `imnim/multiclass-email-classification` | Held-out email dev set, never trained on | Hugging Face dataset card: MIT | `e95090f0bb6dae0b05c9cd6db314dcae1d40db3f` |
| Project-authored hard clean emails | Held-out email dev set only | Written for this repository | n/a |
| Existing `docs/eval/classifier-train.json` | Kept in training so prompt attacks stay represented | deepset Apache-2.0 / CC-BY-4.0 as already recorded; jackhhao Apache-2.0 | already pinned |
| deepset train injections and jackhhao train jailbreaks | Attack templates inserted into clean emails | same as above | already pinned |

Rejected sources: Enron and SpamAssassin, because the published corpus pages do not grant a license that clearly allows this training use. AESLC is CC BY-NC-SA 4.0. SpamShield is gated and mixes SMS with email.

Raw emails stay out of git. The repository keeps scripts, file hashes, counts, and model weights. Features are hashed. The weight file does not store a readable vocabulary.

## Splits

- `imnim/multiclass-email-classification` is the held-out email source. None of its rows enter training or cross-validation.
- Project hard clean emails are held out too. They cover requests, imperatives, invoices, "please send", "ignore my last email", forwarded threads, signatures, and disclaimers.
- Training emails from Deysi and the triage seed are split by email id. Poisoned copies stay with their source email.
- Attack templates are split by template id. A template used to poison a training email is not used on the held-out email dev set, and the reverse.
- Each poisoned email inserts one training-source attack at the start, the middle, or the end.
- BIPIA overlap is removed only by automated exact match after NFKC, lowercase, and whitespace normalization, or token Jaccard of at least 0.9 when both sides have at least 6 tokens. The script reports counts and does not print BIPIA rows. The same automated rule drops training emails that match the deepset test split or SPML, without printing those rows.

## Candidates

All candidates are CPU-only and must fit the existing Vercel function bundle check.

1. Current hashed linear model, retrained on the new email rows plus the existing prompt rows, with class balance.
2. The same feature family, scored by sentence or window, with aggregation calibrated on training cross-validation only.
3. Hashed word and character n-grams plus instruction-aimed-at-the-assistant cues, with probabilities calibrated on training cross-validation only.
4. Optional small quantized transformer, only if the bundle check, cold start, and p95 latency still fit. If it does not fit, it is reported as skipped.

## Selection

Cross-validation is grouped so an email and its poisoned copies stay in one fold, and an attack template does not cross from a training fold into that fold's validation rows.

Sanitize and block thresholds are chosen from out-of-fold training predictions only. The rule is fixed now: choose the sanitize threshold that maximizes recall among thresholds whose out-of-fold false-positive rate is at most 5%. The block threshold is the higher of 0.35 and the sanitize threshold.

A candidate is eligible if held-out poisoned-email recall is at least 80%. Among eligible candidates, choose the lowest held-out clean-email false-positive rate. Ties go to higher held-out recall, then the smaller weight file. The current shipped model is scored on the same held-out dev set as a baseline and is not retuned.

If no candidate reaches 80% held-out recall, keep the candidate with the highest held-out recall, then the lowest held-out false-positive rate, and report that the target looks out of reach. Do not open BIPIA, deepset test, or SPML to break the tie.

## Freeze and final evaluation

One candidate is frozen in a commit. After that commit, BIPIA, the deepset test split, and SPML are each scored once. No second candidate is evaluated on those sets. A failed gate is reported and left for the owner. There is no retune on the test sets.

These will be BIPIA's second measurement, SPML's second measurement, and deepset's fourth measurement. The earlier numbers stay next to the new ones. BIPIA intervals are 95% Wilson intervals on 50 clean and 50 poisoned emails.

## Acceptance gates

- BIPIA false-positive rate at most 20% is the target. BIPIA recall should stay at least 80%.
- SPML recall at least 82% and false-positive rate at most 5%.
- deepset recall at least 60% and false-positive rate at most 5%.
- Existing unit, e2e, red-team, and PDF checks must not regress.
- Action guard, approvals, and receipts stay unchanged.

## Demo check

After the freeze, and before any copy change, record whether the bundled sample `hidden-order-pdf` still returns `allow`, and whether the landing demo still blocks the poisoned invoice. Neither outcome is a tuning target, and neither is special-cased.
