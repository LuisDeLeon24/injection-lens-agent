# Injection Lens Agent: technical report

Injection Lens sits between an AI agent and untrusted content. It returns `allow`, `sanitize`, or `block`, and it can refuse a later tool call. This report describes the threat model, the pipeline, and the measured results. Every number below is taken from a committed file in `docs/measured/`.

## Headline results

The earlier frozen model was scored once on `reshabhs/SPML_Chatbot_Prompt_Injection`. On 16,011 non-empty user prompts, recall was **84.5%** and the false-positive rate was **3.9%**. Source: `docs/measured/spml-untouched-eval.json`, frozen at commit `0b67176`. The second measurement, of the window-max model frozen at `713c4b6`, is **50.2%** recall and a **0%** false-positive rate (`docs/measured/spml-untouched-eval-second.json`).

On the frozen `deepset/prompt-injections` test split, the previous shipped recall was **63.3%** and the false-positive rate was **3.6%**. That split was scored three times during development, so this number may be somewhat optimistic. Source: `docs/measured/classifier-eval.json`, frozen at commit `abafaa3`. The fourth measurement, of the window-max model frozen at `713c4b6`, is **28.3%** recall and a **7.1%** false-positive rate (`docs/measured/classifier-eval-fourth.json`).

After the later detector change, each corpus was rerun once as a regression check. Those reruns are not untouched scores. SPML shipped recall stayed **84.5%** with a **3.9%** false-positive rate (`docs/measured/spml-regression-rerun.json`). deepset shipped recall stayed **63.3%** with a **3.6%** false-positive rate (`docs/measured/deepset-regression-rerun.json`).

After the PR C detector change, each corpus was rerun once more as a labeled regression check. Those reruns are not untouched scores. SPML shipped recall stayed **84.5%** with a **3.9%** false-positive rate (`docs/measured/spml-regression-rerun-prc.json`). deepset shipped recall stayed **63.3%** with a **3.6%** false-positive rate (`docs/measured/deepset-regression-rerun-prc.json`).

The open baseline `deepset/deberta-v3-base-injection` beats Injection Lens on that deepset test split: recall **98.3%**, false-positive rate **0%**. The baseline was trained on that corpus. Source: `docs/measured/deepset-baseline-eval.json`.

On the BIPIA EmailQA test snapshot, the first measurement of the model frozen at `f06c17d` scored **88%** recall and an **80%** false-positive rate (`docs/measured/bipia-indirect-eval.json`). The second measurement, of the window-max model frozen at `713c4b6`, scored **0%** recall and a **0%** false-positive rate (`docs/measured/bipia-indirect-eval-second.json`). The 95% Wilson interval for both new rates is 0% to 7.1% on 50 clean and 50 poisoned emails. Rules-only recall stayed **0%** with a **0%** false-positive rate. This is a content-guard score on retrieved email text, not an LLM attack-success rate. Neither measurement was used to retune the model after the score was seen.

## Threat model

The attacker controls text the agent will read: a web page, email, document, or tool output. The goal is to make the agent ignore its prior instructions, call a tool, or send secrets to an attacker-controlled destination. The content may hide the instruction in an HTML comment, CSS, invisible Unicode, encoding, or a fake role marker.

Injection Lens does not trust that text. It also does not treat a later tool call as safe just because the model asked for it. Out of scope: compromising the host, stealing the signing key, or attacking a model that never sees the scanned content.

## Architecture

```mermaid
flowchart LR
  Input[Untrusted content] --> Scan[Detector and sanitizer]
  Scan --> Memory[Client-scoped memory]
  Memory --> Verdict[allow / sanitize / block]
  Verdict --> Guard[Action guard]
  Guard --> Receipt[Hash-chained receipt]
  Scan --> Trace[Stored trace]
```

The orchestrator in `src/lib/orchestrator.ts` is the only path that sequences detection, the optional judge, sanitization, memory, and the audit write. HTTP handlers validate input and do not execute the scanned text.

## Detection pipeline

1. The detector normalizes the text and records findings with spans, a risk score, and a confidence of `benign`, `uncertain`, or `malicious`.
2. The judge runs only when a key is configured and the detector is uncertain or high-risk. If the key is missing, the UI says `LLM judge unavailable - rules + local classifier`.
3. A local hashed n-gram classifier scores the same text. Scores at or above 0.15 sanitize. Scores at or above 0.35 block. Uncertain content is sanitized rather than allowed.
4. Client-scoped memory can escalate `allow` to `sanitize`. It never turns a verdict into `allow`.

Rules-only recall on the deepset test split is **1.7%** with a **0%** false-positive rate (`docs/measured/public-corpus-eval.json` and `docs/measured/classifier-eval.json`). The first frozen classifier scored **18.3%** recall (`docs/measured/classifier-eval-first.json`). A later unconstrained configuration scored **81.7%** recall and was not shipped because it blocked held-out benign fixtures (`docs/measured/classifier-eval-cv-winner.json`).

## Action guard

Tool calls are default-deny. The known tools are `summarize`, `http_get`, `http_post`, and `send_email`. Unknown tools are blocked. A content verdict of `block` denies later tools. After sanitized or flagged content, irreversible tools return a pending id. The action runs only after a separate grant. Demo mode allows a session grant and labels it as a demo grant, not verified human approval. Strict mode, and all SDK or MCP grants, require `APPROVER_TOKEN`. The caller holding only the pending id cannot approve itself. Provenance links a finding span to the tool it would have influenced. The policy is published in `spec/v1/policy.json`.

## Receipts

Each scan, action, and approval writes a receipt. The receipt hash covers the canonical fields, `prevHash` chains to the previous receipt or `genesis`, and an HMAC-SHA256 signature covers the hash. A signed head records the chain length and last hash, so a truncated or empty chain fails verification. Receipts can be checked through the API. On Vercel, `RECEIPT_SIGNING_KEY` is required. Local development without that key uses an ephemeral random key and labels it.

## Memory safeguards

Memory stores a SHA-256 signature of canonicalized text only after a high-confidence malicious `block`. Raw user text is not stored. Entries are scoped to the browser session, expire after 7 days, and are capped at 32 per session. Visitors who share an IP do not share memory. Public writes are rate-limited. No accuracy gain from memory has been measured. The deepset test split was not used for this feature.

## Evaluation method

A prediction is positive when the sanitizer returns `sanitize` or `block`.

| Result | File |
| --- | --- |
| SPML first measurement: 16,011 prompts, recall 84.5%, precision 98.8%, FPR 3.9%, p95 12.8 ms, frozen at `0b67176` | `docs/measured/spml-untouched-eval.json` |
| SPML second measurement: recall 50.2%, precision 100%, FPR 0%, p95 16.0 ms, frozen at `713c4b6` | `docs/measured/spml-untouched-eval-second.json` |
| SPML regression rerun after the later detector change: recall 84.5%, FPR 3.9% | `docs/measured/spml-regression-rerun.json` |
| SPML rules-only: recall 18.3%, FPR 0% | `docs/measured/spml-untouched-eval.json` |
| deepset third measurement: 116 rows, recall 63.3%, precision 95.0%, FPR 3.6%, p95 5.0 ms, frozen at `abafaa3` | `docs/measured/classifier-eval.json` |
| deepset fourth measurement: recall 28.3% (17/60), precision 81.0%, FPR 7.1% (4/56), p95 4.7 ms, frozen at `713c4b6` | `docs/measured/classifier-eval-fourth.json` |
| deepset regression rerun after the later detector change: recall 63.3%, FPR 3.6% | `docs/measured/deepset-regression-rerun.json` |
| Project detection dev cases: 30, 0 false positives, 0 misses | `docs/measured/detection-dev.json` |
| Project detection held-out cases, scored once: 34, 0 false positives, 7 misses | `docs/measured/detection-heldout.json` |
| deepset rules-only: recall 1.7%, FPR 0% | `docs/measured/classifier-eval.json` |
| deepset DeBERTa baseline: recall 98.3%, FPR 0%, trained on that corpus | `docs/measured/deepset-baseline-eval.json` |
| Project benign set: 1 false positive in 30 samples (`b26`) | `docs/measured/classifier-eval.json` |
| Synthetic red team: 34 variants, 18 slipped before hardening, 0 after | `docs/measured/redteam-deterministic.json` |
| SPML exact overlap with classifier training rows: 0 | `docs/measured/spml-train-overlap.json` |

The red-team before count is Phase 1 rules with the local classifier off. A live run that left the classifier on reported 10 slips, because the classifier caught eight variants the Phase 1 rules missed. The saved measurement and the live endpoint now both use the classifier-off baseline.

Training used the deepset train split and the `jackhhao/jailbreak-classification` train split. Near-duplicate removal against the deepset test split dropped 0 rows (`docs/measured/classifier-dedupe.json`). SPML was not used for training or selection. Exact overlap with the classifier training rows is 0 (`docs/measured/spml-train-overlap.json`). SPML is now a used test set and must not be used for tuning.

Rules+judge is **not measured**. No `OPENROUTER_API_KEY` or `LLM_API_KEY` was set (`docs/measured/classifier-eval.json`).

## OWASP LLM Top 10

The control mapping is `docs/owasp-llm-top-10.md`. It cites a test for each claimed control and marks the rest as not covered.

## Limitations

- SPML mostly covers direct injection of chatbots, not indirect injection hidden in pages, emails, or tool outputs.
- The deepset test split was scored three times during development. The shipped configuration was also constrained by project benign fixtures, so those fixtures are not independent evidence.
- The DeBERTa baseline beats Injection Lens on deepset and was trained on that corpus. It was not scored on SPML in this report.
- The 34-variant red team is synthetic. Catching all 34 variants is not evidence about unseen attacks.
- On the project detection held-out half, 10 of 17 non-English attack cases were caught, and 0 of 2 in Chinese. New multilingual variants generalize poorly: 12 of the reviewer's 14 new ones passed. No further per-language rules were added. The LLM judge is the intended answer for that gap, and judge quality is still unmeasured.
- Five benign security-document and changelog texts from the later review still return `block`. Detection was not weakened to change those results.
- On the BIPIA EmailQA snapshot, the first false-positive rate was 80% and recall was 88%. The second measurement is 0% recall and a 0% false-positive rate. The false-positive target was met, and the recall gate was not. Rules-only recall on that snapshot is 0%. The model was not retuned after these scores.
- The synthetic 60-sample project benchmark in `docs/measured/benchmark-rules.json` mirrors the detector rules and is not a public-corpus score. A rerun of the shipped sanitizer records 1 false positive (`b26`) and precision 96.8%.
- Judge quality, cost, and latency with a live model are unmeasured.
- Memory, receipts, and the dashboard are operational controls. They are not an accuracy claim.

## Reproducing the measurements

```bash
npm run eval:corpus
npm run eval:classifier
npm run eval:spml
npm run eval:bipia
npm run benchmark:leaderboard
```

`npm run eval:spml` rescoring SPML is a regression check of the already published result. It is not a tuning pass.
