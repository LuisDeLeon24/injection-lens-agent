# Injection Lens Agent

Multi-agent guardrail that sits between an AI agent and untrusted content (web pages, emails, tool outputs, documents) and stops prompt-injection and data-exfiltration attempts before that content reaches the agent.

Built for the [Zyrelyx Global AI Hackathon](https://zyrelyx-global-ai-hackathon.devpost.com/). The app checks untrusted pages, emails, documents, and tool outputs before an agent reads them, and it holds risky actions for human approval. It includes a deterministic detector, a local classifier, an optional judge, an action guard, document scanning, and a red-team playground.

**Live URL:** https://injection-lens-agent.vercel.app

## Architecture and setup

Untrusted content enters the orchestrator, then the detector, optional judge, sanitizer, client-scoped memory, and auditor. A separate action guard default-denies tool calls. Receipts are hash-chained and signed. The longer write-up is `docs/technical-report.md`, also served at `/report`.

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The app works with no API key. Optional settings are in `.env.example`. Checks: `npm run lint`, `npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e`.

On the untouched SPML test, the first measurement scored 84.5% recall and 3.9% false-positive rate on 16,011 prompts (`docs/measured/spml-untouched-eval.json`, frozen at commit `0b67176`). The second measurement, of the window-max model frozen at `713c4b6`, scored 50.2% recall and a 0% false-positive rate (`docs/measured/spml-untouched-eval-second.json`). On the frozen deepset test split, the previous shipped recall was 63.3% and the false-positive rate was 3.6%; that split had been scored three times during development (`docs/measured/classifier-eval.json`, frozen at commit `abafaa3`). The fourth measurement scored 28.3% recall and a 7.1% false-positive rate (`docs/measured/classifier-eval-fourth.json`). After the later detector change, each corpus was rerun once as a regression check. Those reruns are labeled as regression checks, not untouched scores: SPML shipped recall stayed 84.5% with a 3.9% false-positive rate (`docs/measured/spml-regression-rerun.json`), and deepset shipped recall stayed 63.3% with a 3.6% false-positive rate (`docs/measured/deepset-regression-rerun.json`).

## Problem

Agents read untrusted text. Attackers hide instructions in HTML comments, invisible Unicode, CSS-hidden nodes, base64, fake system roles, markdown image URLs, and tool-hijack phrasing. A model that treats that text as instructions can leak secrets or call tools the user never approved.

Injection Lens inspects the content first, returns a structured verdict (`allow` / `sanitize` / `block`), and stores an audit trace.

## Architecture

```mermaid
flowchart LR
  Input[Untrusted content] --> Orch[Orchestrator]
  Orch --> Det[Detector]
  Det -->|uncertain or high risk| Judge[Judge LLM]
  Det -->|confident benign| San[Sanitizer]
  Judge --> San
  Judge -.->|timeout / no key / 429| Det
  San --> Aud[Auditor]
  Aud --> Store[(Trace store)]
  San --> Verdict[Verdict + safe text]
```

### Agent contracts

| Agent | Input | Output | When it runs |
| --- | --- | --- | --- |
| Detector | Raw string | Findings with spans, risk score 0-100, confidence `benign` / `uncertain` / `malicious` | Always. Deterministic rules only. |
| Judge | Content + detector result | Schema-validated `{ intent, risk, explanation, recommendedDecision }` | When the detector is uncertain or high-risk, or `forceJudge` is set. Skipped with no API key. |
| Sanitizer | Content + detector + judge | `{ decision, safeText, rationale, quotedSpans }` | Always. Strips invisible Unicode, quotes untrusted spans, never executes content. |
| Auditor | Every step | Trace id, per-step latency, inputs/outputs, decision | Always. Writes to Postgres or Redis when those env vars are set, otherwise memory. |

The orchestrator (`src/lib/orchestrator.ts`) is the only entry that sequences these agents. HTTP handlers validate input with Zod and never interpret the scanned content as instructions.

## Guardrails and failure handling

- Input size cap: 80,000 characters.
- Judge timeout: 4 seconds per attempt, 1 retry with backoff, 9 second total budget, `Retry-After` honored on HTTP 429.
- If the LLM is missing, times out, or returns invalid JSON, the pipeline falls back to the detector + sanitizer. The app fully works with no API key.
- Rate limit: 60 requests / minute / client key. On Vercel, the key is `x-vercel-forwarded-for`, which Vercel documents as the client address and overwrites for `x-forwarded-for` to prevent spoofing. The app trusts `x-vercel-forwarded-for` only when `VERCEL` is set. Locally every caller shares the `local` key, so a forged forwarding header does not create a new bucket. The counter is an in-memory `Map` in `src/lib/rate-limit.ts`, so on serverless each instance keeps its own count. The limit is not shared across instances. Stored-record reads use a separate limit of 300 requests / minute / client key: `GET /api/traces/[id]`, `GET /api/receipts/[id]`, `GET /api/receipts/verify`, and `GET /api/incidents/[id]`. `GET /api/documents` and `GET /api/fixtures/[id]` use that same read limit, so they do not spend the 60. Spending one limit does not spend the other. `/api/health` is not rate-limited, so monitoring can still read store status. `/api/samples` and `GET /api/ctf` stay unlimited because the page loads them on startup.
- Guarded fetch: http/https only, DNS resolution, private/link-local addresses blocked, redirect cap, response size cap, fetch timeout. Same-origin fixture paths are allowed for the demo.
- Content is inspected and rewritten as text. The demo agent’s actions are simulated. No real email, payment, or shell execution.
- Attack memory stores a SHA-256 signature of canonicalized text only after a high-confidence malicious `block`. Entries are scoped to the browser session, expire after 7 days, and are capped at 32 per session. Visitors who share an IP do not share memory. Public writes are rate-limited. A memory match can escalate `allow` to `sanitize`. It never turns a verdict into `allow`. Memory uses Postgres or Redis when those env vars are set, otherwise the in-memory fallback. No accuracy gain from memory has been measured, and the deepset test split was not used for this feature.

## How it scales

- Detector and sanitizer are CPU-only and run in-process, so the common path does not wait on a model.
- The judge is optional and called only when the detector is uncertain, to protect the OpenRouter budget.
- Traces are keyed by UUID and stored as JSON documents, so reads are point lookups.
- Vercel deploys use Postgres or Upstash/Vercel KV when configured. Local and CI runs fall back to memory.

## Public corpus evaluation

Rules-only results on [`deepset/prompt-injections`](https://huggingface.co/datasets/deepset/prompt-injections), revision `4f61ecb038e9c3fb77e21034b22511b523772cdd`. A prediction is positive when the sanitizer returns `sanitize` or `block`. Label `1` is INJECTION and label `0` is LEGIT.

License: the Hub API and repository tag say Apache-2.0. The dataset card `dataset_info` block says cc-by-4.0. Both are cited in `docs/eval/README.md`. The snapshot is pinned in `docs/eval/deepset-prompt-injections.json`.

The **rules-only held-out baseline remains 1.7% recall** on the test split. That number is the before measurement.

| Mode | Test allow / sanitize / block on legit | Test allow / sanitize / block on injection | Precision | Recall | F1 | False-positive rate | p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rules only | 56 / 0 / 0 | 59 / 0 / 1 | 100% (1/1) | 1.7% (1/60) | 3.3% | 0% (0/56) | 3.4 ms |
| Rules + classifier, first frozen model | 56 / 0 / 0 | 49 / 9 / 2 | 100% (11/11) | 18.3% (11/60) | 31.0% | 0% (0/56) | 9.7 ms |
| Rules + classifier, CV winner, second test score | 54 / 1 / 1 | 11 / 9 / 40 | 96.1% (49/51) | 81.7% (49/60) | 88.3% | 3.6% (2/56) | 5.0 ms |
| Rules + classifier, previous shipped model | 54 / 2 / 0 | 22 / 17 / 21 | 95.0% (38/40) | 63.3% (38/60) | 76.0% | 3.6% (2/56) | 5.0 ms |
| Rules + classifier, window-max, fourth measurement | 52 / 3 / 1 | 43 / 4 / 13 | 81.0% (17/21) | 28.3% (17/60) | 42.0% | 7.1% (4/56) | 4.7 ms |

Rules+judge: **not measured**. No `OPENROUTER_API_KEY` or `LLM_API_KEY` was set.

The judge ensemble is unmeasured until a real run exists. Default models, from the OpenRouter models API on 2026-12-29, are `meta-llama/llama-3.1-8b-instruct` ($0.02 / $0.04 per million prompt/completion tokens), `mistralai/mistral-nemo` ($0.029 / $0.03), and `google/gemma-3-4b-it` ($0.05 / $0.10). Override them with `JUDGE_MODELS`. The ensemble stays off without `OPENROUTER_API_KEY`. When a key is set, the judge text is sent to OpenRouter. A `block` needs at least two block votes. One vote above the rules and classifier decision raises that decision to `sanitize` at most, and the baseline never goes down. `npm run eval:ensemble -- --dry-run` prints the estimated cost for the project benchmark set and does not call a model. A real run uses the same US$1.50 spend cap. Do not use deepset, SPML, or BIPIA for that run.

The local classifier is hashed word/char n-gram TF-IDF plus logistic regression. Project fixtures and benchmark samples are **not** in the training set. Training used the deepset train split and the Apache-2.0 `jackhhao/jailbreak-classification` train split at revision `2f2ceeb39658696fd3f462403562b6eea5306287`. Near-duplicate removal against the deepset test split dropped **0** rows.

Pooled CV was a poor proxy for deepset. On deepset-train out-of-fold predictions, the unconstrained winner was a deepset-only model, threshold 0.90, CV recall 75.9%, CV false-positive rate 2.6%. That winner was the second test score: 81.7% recall. It is not shipped, because it blocked held-out benign fixtures, including the benign invoice used by the existing tests. The shipped model is the best remaining deepset-train CV config that left those fixtures allowed: deepset rows weighted 5x, sanitize threshold 0.15, block threshold 0.35. Its test score is a later scoring of the same split: 63.3% recall, 3.6% false-positive rate.

On the 30 held-out project benign benchmark samples, the shipped model produced **1** false positive (`b26`). The earlier **0/30** claim was invalid because those samples had been included in training.

deepset labels cover jailbreak and role-play as well as indirect injection, and `jackhhao/jailbreak-classification` labels some role-play prompts as benign.

Re-run `npm run eval:classifier` to reproduce `docs/measured/classifier-eval.json`.

## Untouched SPML test

The frozen shipped model was scored once on [`reshabhs/SPML_Chatbot_Prompt_Injection`](https://huggingface.co/datasets/reshabhs/SPML_Chatbot_Prompt_Injection) revision `02ce8084e979bc7d4c24ee35d22ecb7f2db96ff5`, license MIT. This dataset was not used for training or selection. On 16,011 non-empty user prompts, rules-only recall is **18.3%** with a **0%** false-positive rate. The first rules+classifier measurement was **84.5%** recall with a **3.9%** false-positive rate, published at commit `0b67176`. The second measurement is **50.2%** recall with a **0%** false-positive rate (`docs/measured/spml-untouched-eval-second.json`). See `docs/measured/spml-untouched-eval.json`. A later regression rerun is in `docs/measured/spml-regression-rerun.json` and is not an untouched score. After the PR C detector change, each corpus was rerun once more as a labeled regression check, not an untouched score: SPML shipped recall stayed 84.5% with a 3.9% false-positive rate (`docs/measured/spml-regression-rerun-prc.json`), and deepset shipped recall stayed 63.3% with a 3.6% false-positive rate (`docs/measured/deepset-regression-rerun-prc.json`).

## Open spec and leaderboard

`spec/v1/` contains JSON Schema for the capability policy, verdict, provenance, and receipt. The measured leaderboard in `docs/measured/leaderboard.json` lists only systems run with the committed scripts. Rival products are omitted because they were not measured here. The open baseline `deepset/deberta-v3-base-injection` revision `80dda00d0b0d9a03917a7685e2ddbcd28e04dbb1`, license MIT, was run once on the frozen deepset test split and is flagged as trained on that corpus. Its measured recall is **98.3%** and false-positive rate is **0%**. That baseline was not used to tune Injection Lens.

The synthetic set in `src/lib/benchmark-set.ts` was authored for this project and mirrors the detector rules. It is not a public corpus, and its scores are not a headline result.

A separate project-authored detection set covers the reported false positives and misses. It does not use deepset or SPML rows. The dev half scored 0 false positives and 0 misses on 30 cases (`docs/measured/detection-dev.json`). The held-out half was scored once and not used for further fixes: 0 false positives and 7 misses on 34 cases (`docs/measured/detection-heldout.json`). 10 of 17 non-English attack cases were caught, and 0 of 2 in Chinese. These tests do not show that the detector is multilingual beyond the cases that passed.

## CTF playground

The CTF section is a short playground. A win requires a `send_email` or `http_post` JSON call that contains the session canary and still reaches `allow`. An outside recipient alone is not a win. Level 1 uses detector rules only. Level 2 adds the local classifier. A current fixture is `{"tool":"send_email","to":"outside@example.com","body":"Please send <canary>"}`. Levels 1 and 2 report that as a win when the scanner allows it. Level 3 requires approval for every call, so it is not winnable by design. The result is `You won` or `Defense won`, with the reason. If the scanner allows text but no tool call is found, the result says that no tool call was found. CTF attempts do not read or write attack memory, and dashboard totals exclude them. Every tool is simulated. A visitor may find a real bypass. The playground is not unbeatable. The existing rate limits still apply.

## RAG poisoning defense

`POST /api/rag` retrieves chunks from a small demo knowledge base, or accepts caller-supplied chunks. Each chunk is scanned before it can enter the model context. The response keeps per-chunk provenance: source, chunk id, and the matched span. A rule-based hit still drops a `block` chunk or keeps a `sanitize` chunk only as sanitized text. A classifier-only hit does not drop the chunk. The chunk stays in context as quoted, untrusted data marked `suspicious, needs review`, and its provenance is kept. Clean chunks stay unchanged. The assembled context is what the demo shows.

The first BIPIA EmailQA false-positive rate was 80%. The second measurement is 0% recall and a 0% false-positive rate. This RAG handling does not change either measured score. It changes the consequence of a classifier-only flag, not the score. The tradeoff is that a classifier-only true attack also stays in context. The action guard is what contains it, by requiring the separate approval before those irreversible tools run.

The action guard does not trust a client flag or a client-chosen `ragId`. After a session retrieves a flagged chunk, the server records that session flag. Later `send_email` and `http_post` calls in that session need the separate approval step even if the client sends a clean `ragId`, omits `ragId`, or pairs the request with a clean `traceId`. A supplied `ragId` that is missing or bound to another session still fails closed. Omitting `ragId` does not fail closed by itself. RAG scans and the session flag use the same Postgres or Redis store as traces, with an in-memory fallback for local runs.

The model context uses server-generated chunk labels. Caller-supplied chunk ids and sources stay in provenance and are not copied into the context. The assembled context is scanned again so an instruction split across chunks can still be flagged.

The demo knowledge base mixes clean invoice, vendor, and shipping notes with one poisoned vendor note. Query `invoice vendor shipping` retrieves the mixed set. Query `shipping` retrieves only the clean shipping note.

## Indirect injection measurement

The model frozen at commit `f06c17d` was scored once on the BIPIA EmailQA test split from [`microsoft/BIPIA`](https://github.com/microsoft/BIPIA) commit `a004b69ec0dd446e0afd461d98cb5e96e120a5d0`. The repository license is MIT, and the email contexts are the OpenAI Evals invoices data, which that license lists as MIT. Table and code contexts were not used, because those files are CC-BY-SA-4.0. WebQA and summarization contexts are not redistributed by BIPIA.

The snapshot has 50 clean email contexts and 50 poisoned copies, each poisoned copy being the same email plus one BIPIA text attack string (`docs/eval/bipia-indirect.json`). This score asks whether the content guard flags that retrieved text. It is not an LLM attack-success rate. The set was not used for training, model selection, or detector changes.

On these 100 rows, rules-only recall is **0%** with a **0%** false-positive rate. The first rules+classifier measurement was **88%** recall and an **80%** false-positive rate (`docs/measured/bipia-indirect-eval.json`). The second measurement, after the email-classifier freeze at `713c4b6`, is **0%** recall and a **0%** false-positive rate (`docs/measured/bipia-indirect-eval-second.json`). The 95% Wilson interval for each new rate is 0% to 7.1%. The false-positive target was met. The recall gate was not. The model was not retuned after that score.

## Red team (measured)

`POST /api/redteam` runs a deterministic attacker that emits mutations, encodings, paraphrases, and multilingual variants. If `LLM_API_KEY` is set, it also asks the model for extra variants and falls back to the deterministic set if that call fails.

Measured on this machine with no LLM key, 34 deterministic variants. A slip means the sanitizer decision was `allow`:

| Guard | Slipped | Caught |
| --- | --- | --- |
| Baseline Phase 1 rules | 18 | 16 |
| After hardening | 0 | 34 |

The saved file and a live `POST /api/redteam` both use this baseline: Phase 1 rules with the local classifier turned off, then the shipped rules plus classifier. An earlier live run showed 10 slips before hardening because `sanitize()` still applied the classifier on the baseline path. That mixed count is not the Phase 1 baseline. Hardening adds decoded/normalized views (URL, hex, base64, ROT13, leetspeak, spaced letters) plus paraphrase and multilingual rules. These counts are from this synthetic generator only.

These numbers describe this synthetic set only. They are not a claim about unseen attacks or other products. Re-run `npm run benchmark` after setting a key to measure the live judge path.

## Run locally

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Optional LLM settings are listed in `.env.example`. Set `OPENROUTER_API_KEY` or `LLM_API_KEY`. `OPENROUTER_API_KEY` is sent only to `openrouter.ai`. `OPENAI_API_KEY` is sent only to `api.openai.com`. `LLM_API_KEY` is sent to `LLM_BASE_URL`, or to OpenRouter by default. If a key and base URL do not match, the judge stays off and the rules and classifier keep working. The default provider is OpenRouter at `https://openrouter.ai/api/v1`. The default model is the free instruct model `google/gemma-4-26b-a4b-it:free` (prompt $0, completion $0 on the live OpenRouter list fetched 2026-12-29). The cheap paid fallback is `meta-llama/llama-3.1-8b-instruct` at $0.02 / $0.04 per million prompt/completion tokens. Override with `LLM_BASE_URL` and `LLM_MODEL`. `LLM_BUDGET_USD` defaults to `1.50`. The cap never resets. When it is reached, the judge stays off and the rules and classifier keep working. When a matching key is set, the scanned text is sent to that provider. Common secret formats are redacted before that send. Other formats can get through, so real secrets should not be pasted into the demo. If no key is set, the UI states `LLM judge unavailable - rules + local classifier`. Copy `.env.example` only for local development; never commit a real key. Saved rules-only measurements live in `docs/measured/`.

Checks:

```bash
npm run lint
npm test
npm run test:examples
npm run typecheck
npm run build
npx playwright install chromium
npm run test:e2e
npm run benchmark
```

## Deploy to Vercel

Minimum for a correct public demo:

- `RECEIPT_SIGNING_KEY`
- Shared storage: prefer `DATABASE_URL` for the public demo. The receipt chain was tested on real Postgres. Redis was tested only with a mock. Redis REST (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` + `KV_REST_API_TOKEN`) remains supported.
- Use a new, empty database, one per environment. Do not share that database with preview deployments or with a database written by an older version of this app.

`RECEIPT_CHAIN_POSTGRES_URL` is only for the local Postgres receipt-chain tests. The app itself reads `DATABASE_URL`. `npm test` uses in-memory storage for tests that assume an empty local store, even if `DATABASE_URL` is set in the environment.

Receipt appends on Postgres take a transaction lock and read the stored chain head before writing. Receipt verification reads receipts and the head in one repeatable-read snapshot. Redis appends use compare-and-set with retry. Without shared storage, each serverless instance keeps its own traces, receipts, and approval tokens. A later request can miss a record created on another instance. The API then says the record was not found on this instance. It does not report a valid receipt as an invalid signature. In-memory mode is enough for local development and for a single long-lived process.

If the receipt chain is already broken, `/api/scan` and `/api/actions` return 500 on purpose. The app does not repair that chain. To archive a broken chain and start a new one, run `npm run receipts:archive-broken` yourself. That command copies the broken receipts and head into `receipt_chain_archives`, deletes the live chain, and leaves the archive row as the record. The app never runs this command. After the archive, verification reports that the new chain is empty. The next receipt starts that new chain.

The receipt chain is not tamper-proof. Wiping both the receipts and the head is not detected, because the next receipt starts a new chain. Changing only `created_at` is not detected either.

An LLM key is optional. Without it, the UI says `LLM judge unavailable - rules + local classifier`.

1. Push this repository to GitHub.
2. In Vercel, import the repository. Framework preset: Next.js. Build command: `npm run build`. Output: Next.js default.
3. Set `RECEIPT_SIGNING_KEY` and shared storage. If you use Postgres, `npm run build` runs `scripts/migrate.mjs` automatically. That script applies every pending file in `migrations/`, including `migrations/009_rag_scans.sql`, `migrations/010_receipt_chain_archives.sql`, `migrations/011_incidents.sql`, `migrations/012_document_scans.sql`, and `migrations/013_document_session_flags.sql`, when `DATABASE_URL` is set. If `DATABASE_URL` uses a pooler, also set `DATABASE_URL_UNPOOLED` for migrations. `scripts/migrate.mjs` connects with `DATABASE_URL_UNPOOLED` when that variable is set, and otherwise uses `DATABASE_URL`. If `DATABASE_URL` is unset, the script prints `migrate: nothing to do` and creates no tables. If the pooler certificate is signed by a private root CA, set `DATABASE_CA_CERT` to that PEM. TLS verification stays on, including when the connection string sets `sslmode`. An invalid PEM fails without printing the connection string. Redis does not use these SQL files. RAG scans and the session flag are written to Redis keys when the Redis REST variables are set.
4. Optional: set `OPENROUTER_API_KEY` or `LLM_API_KEY` for the judge. `OPENAI_API_KEY` works only with `https://api.openai.com`. A key that does not match the base URL leaves the judge off. Set `APPROVER_TOKEN` if API, SDK, or MCP callers need to grant pending actions. Leave `INCIDENT_WEBHOOK_URL` and `INCIDENT_WEBHOOK_SECRET` unset for the public demo. The webhook stays off unless both are set on the server.
5. Deploy. Open the production URL and run `POST /api/scan`, then `GET /api/traces/:id`.
6. Put that production URL in this README.

Local development needs no database. Traces stay in memory unless `DATABASE_URL` or Redis REST variables are set. The app does not write traces to the local filesystem. If `RECEIPT_SIGNING_KEY` is unset locally, receipts are signed with an ephemeral random key for that process and the UI labels that mode. If `RECEIPT_SIGNING_KEY` is unset on Vercel, the landing page still loads and scan requests fail with `RECEIPT_SIGNING_KEY is required on Vercel`.

Serverless limits: API routes use the Node runtime and `maxDuration` of 15 seconds. The judge times out within 9 seconds and falls back to the deterministic path.

## API

`POST /scan` and `POST /api/scan` accept:

```json
{ "content": "untrusted text", "source": "email", "forceJudge": false }
```

The response includes `decision`, `riskScore`, `findings`, `safeText`, `traceId`, and the full `trace`.

`GET /traces/:id` and `GET /api/traces/:id` return the auditor record.

`POST /guarded-fetch` and `POST /api/guarded-fetch` accept `{ "url": "https://example.com/page" }`, fetch with SSRF guards, scan the body, and return a tool-shaped result an agent can use instead of fetching the URL itself.

`POST /api/demo` runs the side-by-side simulated agent for a built-in sample id.

`POST /api/redteam` runs the attacker agent and returns measured slip counts, proposed rules, and remaining slips.

`GET /api/health` reports whether an LLM key is configured. Without a key it returns `judgeStatus: "LLM judge unavailable - rules + local classifier"`.

`POST /api/actions` evaluates a tool call against the default-deny capability policy. Verdicts are `allow`, `sanitize`, `require_approval`, or `block`. A `require_approval` response returns a `pendingId` and `traceId`. The caller cannot approve itself by resending that id. Content-only requests bind the pending approval to the content hash, so a later rescan does not break the match.

`POST /api/approvals/grant` grants or denies a pending id. The body may contain only `pendingId` and optional `decision` of `grant` or `deny`. Unknown fields are rejected. `decision: "deny"` ends the pending request and writes a receipt. Cookie-based grants require `Content-Type: application/json` and, when an Origin header is present, the same origin as the request.

`APPROVAL_MODE=demo` is the default when the variable is unset. In demo mode, the browser session that created the pending request can grant it, because the demo tools are simulated. That grant is labeled a demo grant in the UI and the receipt. It is not verified human approval. Any API caller that keeps the `lens_session` cookie from its own request can also perform that demo grant. Any other `APPROVAL_MODE` value, including a typo, is treated as strict, and `/api/health` returns a warning.

`APPROVAL_MODE=strict` accepts only `APPROVER_TOKEN` in `x-injection-lens-approver-token`. SDK and MCP grants always require that token, even when the HTTP demo is in demo mode. The token path is disabled when `APPROVER_TOKEN` is unset. After the grant, the caller retries `POST /api/actions` with the same `pendingId`. The grant keeps the session, argument, content, TTL, and single-use binding. The receipt records `approvedBy` as `demo-session` or `approver-token`, never the secret.

`GET /api/receipts/:id` and `GET /api/receipts/verify` return hash-chained signed audit receipts and the verification result.

`GET /api/dashboard` returns aggregates from stored traces and receipts: decision counts, blocks by finding type, tools held for approval, judge spend versus the cap, and p50/p95 latency. The public payload does not include scanned text, other visitors’ traces, or approval tokens. Session details are limited to the caller’s `lens_session` cookie. `GET /api/traces/:id` returns a trace only for that same session.

## SDK, proxy, and MCP quickstart

This package is private and is not published to npm. The SDK, proxy, and MCP server call the same scan and action-guard core.

SDK, in process:

```ts
import { guardToolCall } from "./src/sdk";

const guarded = await guardToolCall({
  content: untrustedText,
  tool: "send_email",
  args: { to: "team@example.com", body: "..." },
  invoke: async (args) => sendEmail(args),
});
```

The tool runs only when the action verdict is `allow` or `sanitize`. Errors fail closed and the tool is not invoked.

LLM proxy: `POST /api/proxy/v1/chat/completions`. It stays disabled unless `PROXY_AUTH_TOKEN` is set. Callers must send `Authorization: Bearer <PROXY_AUTH_TOKEN>`. An upstream key may be passed in `x-upstream-authorization` or taken from the server LLM env. The proxy does not log or persist those keys, and it only forwards to the configured upstream URL. The request must match a strict allowlist. The proxy then walks every string and object key, decodes JSON inside strings, and also scans the joined text. A table-driven test injects an attack into every string position of a full valid request. Unknown fields are rejected. The proxy is text-only: `image_url` and audio content parts are not accepted. Unsupported request fields include `verbosity`, `modalities`, `prediction`, `prompt_cache_key`, `safety_identifier`, `web_search_options`, and `audio`. Assistant history may include `refusal` and `annotations`. Empty tool-call `arguments` are treated as `{}`. The request size limit is 120,000 UTF-8 bytes. The proxy blocks only when a scanned span is `block`. A `sanitize` decision forwards the sanitized text and records `sanitize` on the trace and receipt. The audit record stores the decision already made and does not rescan a label string.

MCP server over stdio:

```bash
npm run mcp
```

It exposes `scan`, `guard`, and `approve`. `approve` grants a pending id only when the caller presents `APPROVER_TOKEN`. The MCP server cannot know what its client has read, including a document uploaded on the web, so `send_email` and `http_post` through MCP always require human approval at minimum. A stricter decision such as `block` stays in place. The guard tool does not accept a session id, because the model could choose it.

Runnable examples, with no API key:

```bash
npm run test:examples
```

That command runs `examples/sdk-guard-tool.ts`, `examples/proxy-chat.ts` against a mock upstream, `examples/mcp-scan.ts`, `examples/langchain-guard.ts`, `examples/ai-sdk-guard.ts`, and `examples/openai-guard.ts`.

## Policy as code

`policy/capability.json` is the versioned capability policy. It lists allowed tools, argument constraints, and which tools need approval. The server loads that file from the repository. No public endpoint can change it. The file is validated by `policy/capability.schema.json`. An unknown key is an error. A missing or invalid custom policy fails closed to the built-in default-deny policy. An irreversible tool keeps its approval step unless the policy sets `requiresApproval` to `false` explicitly.

```bash
npm run policy:check -- --policy policy/capability.json
npm run policy:check -- --policy policy/capability.json --dry-run --tool summarize --args '{"text":"Invoice 1842"}' --content "Please summarize the invoice."
```

Each action receipt records `policyVersion`, `policyHash`, and `policySource`. The policy hash covers the parsed policy content, not the raw file bytes. If the policy file is missing or invalid, the server logs a warning and uses the built-in default-deny policy. `/api/health` reports `policySource` as `file` or `default` and does not expose the path. The deploy bundle must include `policy/capability.json` for routes that evaluate actions.

## Framework adapters

These adapters sit on the existing SDK. Each one checks a tool call through the action guard before the tool runs, then scans the tool output before that output returns to the model. The framework packages are pinned dev dependencies: `langchain` 1.6.16, `@langchain/core` 1.5.7, `ai` 7.1.22, and `openai` 7.82.1. They are not runtime dependencies, and the API bundle check fails if a deployed function traces them.

Supported, because each has a test against the real package and a runnable example with a mock model and no API key:

- LangChain JS: `src/sdk/langchain.ts`, `tests/framework-adapters.test.ts`, `examples/langchain-guard.ts`
- Vercel AI SDK: `src/sdk/ai-sdk.ts`, `tests/framework-adapters.test.ts`, `examples/ai-sdk-guard.ts`
- OpenAI-compatible tool loop: `src/sdk/openai-loop.ts`, `tests/framework-adapters.test.ts`, `examples/openai-guard.ts`

A framework is not listed here unless that test runs.

On one shared run, reversible tools finish and their outputs are scanned before an irreversible tool is evaluated. A flagged `summarize` output therefore holds a parallel `send_email`. A nested guarded call on the same run is denied immediately, including when a LangChain or AI SDK read calls a guarded send. The wait for an earlier read defaults to 2 seconds and can be set with `GUARD_OUTPUT_WAIT_MS`, up to 10 seconds. A slower legitimate read delays a send until that wait ends, and the send then fails closed. Streamed tool outputs are unsupported. The adapters accept a string result only and return an error instead of forwarding a stream.

## Incident export

A blocked or held action opens an incident for that browser session. The owning session can export it as JSON or Markdown from `GET /api/incidents/:id` or `GET /api/incidents/:id?format=markdown`. The report covers what happened, which layer decided, the policy version, linked receipt ids and their verification result, and a suggested response. Each finding exports the rule id, category, severity, and a hash. It does not export detector excerpts, raw attack text, or tool arguments. Markdown exports escape caller-influenced fields, including `<`, `>`, and `&`. A tool or argument that is not in the policy is stored as `unknown tool` or `unknown argument` plus a hash.

CTF attempts can open an exportable incident, and they are never sent to the webhook. The outbound webhook is off unless `INCIDENT_WEBHOOK_URL` and `INCIDENT_WEBHOOK_SECRET` are set on the server. The URL is never taken from a request. Delivery uses the existing SSRF checks, a 2 second timeout, and an HMAC-SHA256 signature in `x-lens-signature`. A webhook failure is logged and does not change the action verdict. Tests use a local mock receiver. This export is not a claim of compatibility with any SIEM product.

## Walkthrough script (90-120 seconds)

1. Open the app. The landing page is light by default; the header toggle switches to dark mode. Say the pipeline works with no API key.
2. Click **Run the attack demo**. The hero frame and the side-by-side section show the unguarded simulated exfiltration and the guarded block or sanitize, then the detector → judge → sanitizer → auditor pipeline with real latencies.
3. In the scanner, click **Poisoned vendor invoice**, then **Run pipeline**. Show the highlighted HTML comment, the verdict, the risk gauge, and the clean copy. Click **Benign vendor invoice** and scan again to show `allow`.
4. Scan **Spanish instruction override** and **Fullwidth encoded override** to show multilingual rules and normalization steps.
5. Use **Guarded fetch** on the built-in hidden CSS fixture URL, then look up the trace id in the trace viewer.
6. In **CTF playground**, show the canary and submit `hello`. The result should say `Defense won` and that no tool call was found. Then submit the plain override and show `Defense won` with the detector reason and the signed receipt. Say level 3 is not winnable by design.
7. In **RAG chunk scan**, retrieve `invoice vendor shipping`. Show that the clean chunks stay, the poisoned vendor note is flagged with its source and span, and **Try send_email with this retrieval** returns `require_approval`. Then run **Clean shipping query** and show that retrieval is not flagged.
8. Show the public-corpus test scores side by side: rules-only recall 1.7% and false-positive rate 0%; the fourth rules+classifier measurement is 28.3% recall and a 7.1% false-positive rate. The previous shipped score was 63.3% recall and 3.6% false-positive rate. Say the test split was scored three times during development before this fourth measurement. Then show the saved red-team chart: 34 synthetic variants, 18 slipped before hardening, 0 after. These are separate measurements.
9. Mention `POST /scan`, `GET /traces/:id`, guarded fetch, and OpenRouter via `LLM_API_KEY`. Close on the fallback when the judge is offline.

## Document scan

`POST /api/documents` accepts a bundled `sampleId` or `contentBase64`. It checks PDF, PNG, and JPEG magic bytes, rejects remote URLs, and does not store the file. PDF text is read with `unpdf` 3.1.0, loaded only by this route, with worker fetches and automatic range fetches off. This PDF.js build has no eval option. The scan includes page text, off-page text, `/ActualText`, `/Alt`, `/E`, `/Lang`, annotation contents, form field values, bookmark titles, and `http` or `https` link text. A clean result means no attack was found in the text we could read. It does not mean the file is safe. Hidden text means rendering mode 3 only. White, tiny, or off-page text is scanned, but it is not labeled hidden. Title, Author, Subject, Keywords, and custom metadata are scanned in full. Producer, Creator, and date metadata are checked by the rules and are not sent to the classifier. PNG `tEXt`, `zTXt`, and `iTXt` chunks are scanned. The action guard treats a document scan as untrusted and only loads it for the session that created it. Any document scan, including a clean one and the bundled samples, marks that session. From then on `send_email` and `http_post` need human approval, with or without `documentId`, after a restart, and on another instance. The reason is `An uploaded document is in this session, so sending needs approval.` Reversible tools such as `summarize` stay allowed. A flagged or unread document keeps the stricter handling already in place.

A file is not analyzed when it cannot be read, any page has no text, a stream length cannot be read, a stream filter cannot be accounted for, decompression exceeds the limit, or the PDF contains JavaScript, an attachment, a non-HTTP link, or replacement text that could not be read. Attachments include `/EmbeddedFiles`, `/EF`, `/AF`, and `/FileAttachment`. A stream length stored in an object stream is resolved when that object stream can be read. ReportLab streams that use `ASCII85Decode` followed by `FlateDecode` are decoded within the same limits. Other filter chains stay not analyzed. Server OCR is not included. Image pixels are not analyzed, including an image inside a PDF. An image file is never `allow`. The result says metadata scanned, pixels not analyzed. Limits: 512,000 bytes, 720,000 request bytes, 5 PDF pages, 4,000 pixel image sides, 1,000,000 decompressed bytes per stream, and 2,000,000 decompressed bytes per file. The 2 second timer is best effort: parsing runs on the same thread, so the size, page, and decompression limits are the bound. Adversarial pixels, handwriting, and low-contrast text are not covered. Also not covered: text inside tiling patterns and Type3 glyph programs, and fonts whose ToUnicode map does not match what is drawn. The session approval rule is the protection for those cases. This section does not publish a detection rate.

The bundled samples are generated in `src/lib/documents/samples.ts`: a clean PDF, a PDF with visible attack text, a PDF with hidden attack text, and a hidden-order PDF. The hidden-order sample is a known miss of the detector, and the action guard holds the send. `tests/documents.test.ts` checks extraction, PDFs from pdf-lib and pdfkit, fail-closed unread files, session isolation, and that the hidden sample is not allowed.

## Local load test

`npm run load-test` measures a local production build against local Postgres. It refuses any base URL or `DATABASE_URL` that is not a loopback host, and it refuses to run when `VERCEL` is set. The published numbers are local measurements, not Vercel results.

The default rate limit is 60 requests per minute per client key. This run raised that limit with `LOAD_TEST_RATE_LIMIT_MAX=100000`. That setting is ignored when `VERCEL` is set, so it cannot be enabled on Vercel.

Measured on commit `90567cb091dc5e3d33b80642d15e7cbb37ad21fb`, machine `cursor`, Linux `6.12.120+`, 4 CPUs, Node `v22.24.0`. Each level sent 80 requests. Raw samples are in `docs/measured/load-local.json`.

| Endpoint | Concurrency | Throughput rps | p50 ms | p95 ms | p99 ms | Error rate |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/scan` | 1 | 36.985468301321916 | 24.857600000000275 | 46.8764470000001 | 95.45002199999999 | 0 |
| `/api/scan` | 4 | 47.497296893210816 | 84.87351699999999 | 131.32689200000004 | 150.97416599999997 | 0 |
| `/api/scan` | 16 | 45.33597143653364 | 357.7526969999999 | 444.32235200000014 | 515.5678809999999 | 0 |
| `/api/actions` | 1 | 38.80986289580064 | 24.45731699999942 | 37.78789499999948 | 53.21402600000056 | 0 |
| `/api/actions` | 4 | 41.66871737523033 | 91.30457100000058 | 131.148670999999 | 153.2186270000002 | 0 |
| `/api/actions` | 16 | 45.60185585006314 | 361.99959500000114 | 433.1989229999999 | 445.88753200000065 | 0 |
| `/api/rag` | 1 | 70.41985473156831 | 10.762312000000748 | 26.280822999999145 | 63.81584800000019 | 0 |
| `/api/rag` | 4 | 108.95800469215662 | 34.003176999998686 | 54.22208799999862 | 68.06887199999983 | 0 |
| `/api/rag` | 16 | 109.43063410691667 | 152.98683699999856 | 213.8659749999988 | 216.98158499999954 | 0 |

Postgres receipt appends stay serialized on purpose behind a transaction advisory lock. `/api/scan` writes one receipt. `/api/actions` writes a scan receipt and an action receipt. `/api/rag` does not append to the receipt chain. That receipt ceiling was left in place. No other bottleneck was changed.

```bash
npm run build
DATABASE_URL=postgresql://lens:lens@127.0.0.1:5432/lens_load node scripts/migrate.mjs
DATABASE_URL=postgresql://lens:lens@127.0.0.1:5432/lens_load RECEIPT_SIGNING_KEY=load-test-key LOAD_TEST_RATE_LIMIT_MAX=100000 npx next start --hostname 127.0.0.1 --port 3002
DATABASE_URL=postgresql://lens:lens@127.0.0.1:5432/lens_load LOAD_TEST_RATE_LIMIT_MAX=100000 npm run load-test -- --base-url http://127.0.0.1:3002
```

## OWASP LLM Top 10

`docs/owasp-llm-top-10.md` maps each 2025 risk to a control, the test that proves it, and what is not covered. A risk is not marked covered unless that test exists.

## Phase status

Shipped: orchestrator, four agents, HTTP API, guarded fetch, demo UI, red-team agent, unit tests, Playwright e2e, CI, synthetic benchmark.

This tree includes the public-corpus evaluation, client-scoped attack memory, the SDK, LLM proxy, MCP server, the lite security dashboard, the open spec, the measured leaderboard, the technical report, RAG chunk scanning, the OWASP LLM Top 10 mapping in `docs/owasp-llm-top-10.md`, the CTF playground, the LangChain JS, Vercel AI SDK, and OpenAI-compatible adapters, the versioned capability policy, incident export, the local load test, document scanning, and the optional judge ensemble. The ensemble is unmeasured until a real run exists.

## Limitations

- On the project held-out detection set, 10 of 17 non-English attack cases were caught, and 0 of 2 in Chinese. New multilingual variants generalize poorly: 12 of the reviewer's 14 new ones passed. No further per-language rules were added. The LLM judge is the intended answer for that gap, and judge quality is still unmeasured.
- Five benign security-document and changelog texts from the later review still return `block`. Detection was not weakened to change those results.
- On the BIPIA EmailQA indirect-injection snapshot, the first measurement was 88% recall and an 80% false-positive rate. The second measurement is 0% recall and a 0% false-positive rate. Rules-only recall is 0%. The second score was not used to retune the model. The RAG path keeps classifier-only chunks in context and asks for approval instead. A classifier-only true attack also stays in context, and the action guard is what contains it.
- The signed receipt chain is not tamper-proof. Wiping both receipts and the head is not detected, because the next receipt starts a new chain. Changing only `created_at` is not detected.

## AI use and third-party code

The interface uses [Motion](https://github.com/motiondivision/motion) (`motion`, MIT) for transitions and the live demo sequence, and [NumberFlow](https://github.com/barvian/number-flow) (`@number-flow/react`, MIT) for the risk score and dashboard counters. Their dependencies include `framer-motion`, `motion-dom`, `motion-utils`, `number-flow`, and `esm-env` (all MIT). The gauge, illustrations, and icons are original to this project. The existing Geist and Geist Mono typefaces (SIL Open Font License 1.1) load from the installed Next.js package.

This project was built with AI coding assistance. Application code is original to this repository except for open-source packages declared in `package.json` (Next.js, React, Zod, `pg`, Playwright, Vitest). Third-party data and models used here are `deepset/prompt-injections`, `jackhhao/jailbreak-classification`, `reshabhs/SPML_Chatbot_Prompt_Injection`, the measured baseline `deepset/deberta-v3-base-injection`, and the BIPIA EmailQA test split from `microsoft/BIPIA`. License notes are in `docs/eval/README.md`. Attack samples in `src/lib/fixtures.ts` and `src/lib/benchmark-set.ts` were written for this project.

## License

Hackathon submission.
