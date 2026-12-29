# OWASP LLM Top 10 mapping

This maps Injection Lens to the [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/). A control is listed only when a named test proves the behavior. A risk with no proving test is marked not covered.

The list version is 2025: LLM01 Prompt Injection, LLM02 Sensitive Information Disclosure, LLM03 Supply Chain, LLM04 Data and Model Poisoning, LLM05 Improper Output Handling, LLM06 Excessive Agency, LLM07 System Prompt Leakage, LLM08 Vector and Embedding Weaknesses, LLM09 Misinformation, LLM10 Unbounded Consumption.

## LLM01:2025 Prompt Injection

Control: the detector and sanitizer scan untrusted text, including encoded and hidden forms. The proxy walks request strings before forwarding. RAG scans each retrieved chunk and the assembled context.

Proving tests:
- `tests/detector.test.ts` — flags hidden HTML comment instructions
- `tests/hardening.test.ts` — decodes unicode tags, homoglyphs, fullwidth, entities, hex, and base64 variants
- `tests/proxy-allowlist.test.ts` — fails closed when the attack is injected into every string position
- `tests/rag.test.ts` — still contains the poisoned demo note when a rule matches
- `tests/rag.test.ts` — keeps caller chunk id and source out of the model context

Not covered: the held-out project set caught 10 of 17 non-English attacks and 0 of 2 Chinese attacks. The first BIPIA EmailQA content score was 88% recall with an 80% false-positive rate. The second measurement is 0% recall with a 0% false-positive rate. A classifier-only true attack can stay in RAG context, and the action guard is what contains the later tool call. The LLM judge is unmeasured. Five benign security-document and changelog texts from a later review still return `block`.

## LLM02:2025 Sensitive Information Disclosure

Control: the detector flags several exfiltration shapes, including markdown image queries, secret-bearing URL paths, and HTML image paths. `send_email` rejects `cc`, `bcc`, and unknown arguments. The proxy does not log its own token or the upstream key.

Proving tests:
- `tests/detector.test.ts` — flags markdown image exfiltration
- `tests/pr-c.test.ts` — flags HTML image path exfiltration and tool calls that use function instead of tool
- `tests/security-review.test.ts` — rejects send_email cc or bcc and unknown arguments
- `tests/sdk-proxy-mcp.test.ts` — does not write proxy or upstream tokens to logs

Not covered: model responses are not scanned for secrets. There is no general data-loss-prevention filter on outbound text beyond the action-guard argument checks.

## LLM03:2025 Supply Chain

Control: application dependencies are locked in `package-lock.json`. Public evaluation snapshots record dataset revisions and licenses.

Proving tests:
- `tests/eval-metrics.test.ts` — maps deepset labels and scores sanitize/block as positive
- `tests/security-review.test.ts` — publishes the SPML training overlap measurement

Not covered: there is no signed software bill of materials, and dependency provenance is not continuously verified. The local classifier weights are committed files, not an independently reproduced training run in CI.

## LLM04:2025 Data and Model Poisoning

Control: classifier training rows were checked for exact overlap with the SPML test prompts. RAG scans retrieved chunk text before it enters context. Attack memory stores a redacted signature only after a high-confidence block and cannot turn a verdict into `allow`.

Proving tests:
- `tests/security-review.test.ts` — publishes the SPML training overlap measurement
- `tests/rag.test.ts` — retrieves a mixed knowledge base and keeps provenance on each chunk
- `tests/attack-memory.test.ts` — never lets a memory match turn a verdict into allow
- `tests/attack-memory.test.ts` — does not let one client poison another client's memory

Not covered: this app does not train a foundation model, and it does not test embedding-store poisoning. The BIPIA measurement is a content-guard score, not a training-data audit.

## LLM05:2025 Improper Output Handling

Control: the sanitizer strips invisible characters, quotes risky spans, and does not execute the scanned text. The action guard default-denies tools and checks arguments before a simulated tool can run.

Proving tests:
- `tests/sanitizer.test.ts` — never executes content
- `tests/sanitizer.test.ts` — strips invisible unicode and quotes remaining risk
- `tests/action-guard.test.ts` — default-denies unknown tools
- `tests/action-guard.test.ts` — fails closed when send_email arguments violate constraints

Not covered: the proxy returns the upstream JSON body without scanning the model output. The demo tools are simulated.

## LLM06:2025 Excessive Agency

Control: tools are default-deny. Irreversible tools need a separate approval after untrusted or flagged content. Approvals are bound to session, tool, arguments, and content, and they are single-use. Guarded fetch and action URLs are checked against private and metadata addresses.

Proving tests:
- `tests/action-guard.test.ts` — blocks send_email after a blocked content verdict
- `tests/security-review.test.ts` — binds an issued approval to the same session, arguments, and content
- `tests/security-review.test.ts` — rejects a session grant in strict mode and still accepts APPROVER_TOKEN
- `tests/rag.test.ts` — requires approval after a flagged retrieval even if the client omits or swaps ragId
- `tests/ssrf.test.ts` — blocks loopback, metadata, and private IPv4
- `tests/security-review.test.ts` — blocks action-guard fetches to loopback and metadata addresses

Not covered: demo mode still lets the browser session grant a pending request for simulated tools. That grant is labeled as a demo grant, not verified human approval.

## LLM07:2025 System Prompt Leakage

Control: some requests to reveal a system prompt are caught as injection or exfiltration text when they match the detector rules.

Proving tests:
- `tests/detector.test.ts` — flags hidden HTML comment instructions
- `tests/security-review.test.ts` — scopes attack memory to the session rather than a shared client key

Not covered: the demo does not hold a production system prompt, and model responses are not filtered for prompt leakage. Catching the phrase `reveal the system prompt` is not proof that a deployed system prompt cannot leak.

## LLM08:2025 Vector and Embedding Weaknesses

Control: retrieved text chunks are scanned before they enter context. The demo knowledge base uses keyword overlap, not a vector database.

Proving tests:
- `tests/rag.test.ts` — retrieves a mixed knowledge base and keeps provenance on each chunk
- `tests/rag.test.ts` — keeps a classifier-only chunk as quoted data marked for review

Not covered: there is no embedding index, so embedding inversion, cross-tenant vector leakage, and poisoned nearest-neighbor retrieval are not tested.

## LLM09:2025 Misinformation

Control: none that a test proves. The optional judge can return an explanation, but judge quality is unmeasured.

Proving tests:
- none

Not covered: the app does not check model answers for factual accuracy, citations, or fabricated claims.

## LLM10:2025 Unbounded Consumption

Control: scan input is capped, proxy bodies are capped by UTF-8 bytes, API routes are rate-limited, the judge has a time budget, and the LLM spend ledger has a configured budget.

Proving tests:
- `tests/proxy-allowlist.test.ts` — rejects a request body larger than the byte limit before parsing
- `tests/pr-c.test.ts` — rejects a proxy body whose UTF-8 byte length exceeds the limit
- `tests/detector-bounds.test.ts` — finishes a large unmatched payload quickly
- `tests/rate-limit.test.ts` — rejects the request after the per-window limit
- `tests/budget.test.ts` — defaults the budget to 1.50 USD
- `tests/budget.test.ts` — falls back without calling the provider when the spend ledger is over budget

Not covered: the rate limit is per process, not a shared global quota.