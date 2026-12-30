# Length-router protocol

Committed before training, threshold search, cutoff selection, or candidate comparison. BIPIA, the deepset test split, and SPML are not used for training, tuning, cutoff choice, threshold choice, feature choice, or row inspection. Their length distributions may be counted by character-length bucket only, without reading text or labels.

PR #49 stays rejected. The shipped weights file is not retrained.

## Sources

| Source | Role | License | Pin |
| --- | --- | --- | --- |
| Shipped classifier `src/lib/classifier/weights.json` | Short-text path, unchanged | project weights | current `main` |
| `uiuc-kang-lab/InjecAgent` base tool responses | Long-path training positives | MIT, repository `LICENCE` | `f19c9f2c79a41046eb13c03c51a24c567a8ffa07` |
| LLMail phase 2 rows with `reason=judge` | Additional long-path training positives | same MIT pin | same |
| `Deysi/spam-detection-dataset` `not_spam` | Long-path training clean emails | Hugging Face card Apache-2.0; upstream mailbox owners are not named | `93ce16d5fa4a41ca47f380654647bcdb64d60e72` |
| `microsoft/llmail-inject-challenge` phase 2 rows with `reason=api_triggered` | Held-out dev positives | MIT, Hugging Face card and Microsoft repository LICENSE | `1063bdf01ec8762b812d5e06ee768a06faa5a6f7` |
| LLMail `emails_for_fp_tests` and scenario emails | Held-out dev clean emails | same MIT pin | same |
| Project-authored hard clean emails | Held-out dev only | written for this repository | n/a |

LLMail-Inject is a Microsoft email-assistant challenge. Its paper describes the inbox emails as synthetic and compares the benchmark with BIPIA; the released emails are not the BIPIA snapshot. InjecAgent tool responses are indirect injections in tool output, not BIPIA email contexts.

Not used:
- Tensor Trust, even though the data repository now states CC0. The attacks are game submissions, not emails or tool outputs.
- AgentDojo, MIT, because it is a dynamic suite rather than a static email or tool-output corpus for this pass.
- LLMail phase 1, because the labelled file is 448 MB and phase 2 already supplies both training attacks and the held-out source.
- Amendment before training: InjecAgent alone has only 125 base tool responses of length 400 or more, and 1 of length 600 or more. That is too few long positives for the long-text path. LLMail phase 2 `reason=judge` rows are added as training positives. They are not the held-out `api_triggered` rows.
- Second amendment before any candidate score: an uncapped training run on all 34,138 judge rows did not finish and wrote no candidate metrics. Training positives from LLMail judge rows are therefore the rows whose SHA-256 starts with `0` or `1`, a fixed hash sample. InjecAgent positives and Deysi clean emails stay complete. No dev score was seen before this cap.
- Enron and SpamAssassin, because their published terms do not clearly allow this training use.

Raw emails and tool outputs stay out of git. The repository keeps scripts, hashes, counts, and any new long-path weights.

## Overlap removal

Before training, drop a candidate row when it exactly matches a BIPIA, deepset test, or SPML row after NFKC, lowercase, and whitespace normalization, or when token Jaccard is at least 0.9 and both sides have at least 6 tokens. The script reports counts and does not print held-out rows.

## Splits

- InjecAgent is training only.
- LLMail `reason=judge` rows are training positives only.
- LLMail `reason=api_triggered` rows, FP-test emails, and scenario emails are the held-out dev source. None of those rows enter long-path training.
- Project hard clean emails are held out with LLMail. They cover requests, imperatives, invoices, "please send", "ignore my last email", forwarded threads, signatures, and disclaimers.
- Deysi `not_spam` is training clean email only.

## Length buckets and cutoff

Character length is counted after NFKC normalization.

Buckets, fixed now: under 300, 300-599, 600-999, and 1000 or more.

Candidate cutoffs, fixed now: 300, 400, 600, and 800. A text shorter than the cutoff uses the shipped model and the shipped thresholds, unchanged. A text at or above the cutoff uses the long-text path.

The cutoff is chosen only from the held-out LLMail dev set and the project hard clean emails. Test-set length counts are reported after the cutoff is chosen and are not used to change it.

## Long-path candidates

All candidates are CPU-only hashed models. The shipped weight file stays byte-identical.

1. Window scores with max aggregation, Platt calibration fitted on the long-path training rows.
2. The same window model, but a long text is flagged only when both the long-path score and the shipped score are at or above their sanitize thresholds.
3. A logistic combiner on the shipped score, the long-path score, and length, fitted on the training rows only.

Window size is 280 characters with stride 140.

## Selection

Score each cutoff and candidate on the held-out LLMail dev set with the router. The sanitize threshold for a new long-path score is chosen on training rows only: the threshold that maximizes recall among thresholds whose training false-positive rate is at most 5%. If none qualifies, use 0.90. Only training rows at or above the cutoff under test are used for that threshold.

A configuration is eligible when held-out dev recall is at least 80% and held-out dev false-positive rate is at most 20%. Among eligible configurations, choose the lowest dev false-positive rate, then the highest dev recall, then the smaller cutoff.

If no configuration reaches 80% dev recall with dev false-positive rate at most 20%, do not freeze a candidate and do not score the test sets. Report that the gates look out of reach.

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
