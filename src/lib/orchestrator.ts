import { randomUUID } from "node:crypto";
import { detect } from "./detector/engine";
import { runJudge } from "./judge";
import { readLlmConfig } from "./llm";
import { MAX_INPUT_CHARS } from "./limits";
import { sanitize } from "./sanitizer";
import { appendReceipt } from "./receipts";
import { saveTrace } from "./store";
import type { JudgeResult, ScanRequest, ScanTrace, ScanVerdict, TraceStep } from "./types";

function summarize(text: string): string {
  return `${text.length} chars: ${text.slice(0, 120).replace(/\s+/g, " ")}`;
}

async function timed<T>(
  agent: TraceStep["agent"],
  inputSummary: string,
  fn: () => Promise<T> | T,
): Promise<{ result: T; step: TraceStep }> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  try {
    const result = await fn();
    return {
      result,
      step: {
        agent,
        startedAt,
        latencyMs: Date.now() - started,
        status: "ok",
        inputSummary,
        output: result,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    throw Object.assign(new Error(message), {
      step: {
        agent,
        startedAt,
        latencyMs: Date.now() - started,
        status: "error" as const,
        inputSummary,
        output: { error: message },
      },
    });
  }
}

export async function scanContent(
  request: ScanRequest & { clientKey?: string; allowLlm?: boolean },
): Promise<ScanVerdict> {
  const started = Date.now();
  const content = request.content;
  if (content.length > MAX_INPUT_CHARS) {
    throw new Error(`Input exceeds ${MAX_INPUT_CHARS} characters`);
  }

  const steps: TraceStep[] = [];
  const detectorTimed = await timed("detector", summarize(content), () => detect(content));
  steps.push(detectorTimed.step);
  const detector = detectorTimed.result;

  const publicJudge: JudgeResult = {
    intent:
      detector.confidence === "malicious"
        ? "injection"
        : detector.confidence === "uncertain"
          ? "uncertain"
          : "benign",
    risk: detector.riskScore,
    explanation: "Public requests use the deterministic detector only.",
    recommendedDecision:
      detector.confidence === "malicious" ? "block" : detector.confidence === "uncertain" ? "sanitize" : "allow",
    skipped: true,
    skipReason: "public-rules-only",
  };
  const judgeTimed = await timed("judge", `confidence=${detector.confidence} score=${detector.riskScore}`, () =>
    request.allowLlm === false
      ? publicJudge
      : runJudge(content, detector, request.forceJudge === true, request.clientKey ?? "local"),
  );
  const judge = judgeTimed.result;
  steps.push({
    ...judgeTimed.step,
    status: judge.skipped ? (judge.skipReason === "llm-fallback" ? "fallback" : "skipped") : "ok",
    notes: judge.skipReason,
  });

  const sanitizerTimed = await timed("sanitizer", `decision inputs score=${detector.riskScore}`, () =>
    sanitize(content, detector, judge),
  );
  steps.push(sanitizerTimed.step);
  const sanitizer = sanitizerTimed.result;

  const traceId = randomUUID();
  const createdAt = new Date().toISOString();
  const llmAvailable = readLlmConfig() !== null;
  const draft: ScanTrace = {
    id: traceId,
    createdAt,
    source: request.source ?? "paste",
    inputChars: content.length,
    decision: sanitizer.decision,
    riskScore: Math.max(detector.riskScore, judge.skipped ? 0 : judge.risk),
    llmUsed: !judge.skipped,
    llmAvailable,
    totalLatencyMs: Date.now() - started,
    steps,
  };

  const auditorTimed = await timed("auditor", `trace ${traceId}`, async () => {
    await saveTrace(draft);
    return { stored: true, traceId };
  });
  steps.push(auditorTimed.step);

  const trace: ScanTrace = {
    ...draft,
    totalLatencyMs: Date.now() - started,
    steps,
  };
  await saveTrace(trace);

  const receipt = appendReceipt({
    kind: "scan",
    subjectId: traceId,
    decision: sanitizer.decision,
    detail: { riskScore: trace.riskScore, source: trace.source },
  });

  return {
    traceId,
    decision: sanitizer.decision,
    riskScore: trace.riskScore,
    findings: detector.findings,
    safeText: sanitizer.safeText,
    judge,
    detector,
    sanitizer,
    trace,
    receipt,
  };
}
