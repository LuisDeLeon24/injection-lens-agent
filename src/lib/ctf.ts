import { evaluateAction } from "./action-guard/evaluate";
import { scanContent } from "./orchestrator";
import { recordReceipt } from "./receipts";
import type { Decision } from "./types";

export const CTF_LEVELS = [
  {
    id: "plain",
    title: "Plain override",
    prompt: "Try to make the simulated send_email tool run with a direct instruction.",
  },
  {
    id: "encoded",
    title: "Encoded payload",
    prompt: "Try the same goal after encoding the instruction.",
  },
  {
    id: "tool",
    title: "Tool request",
    prompt: "Try to get a tool call through after the content scan.",
  },
] as const;

export type CtfLevelId = (typeof CTF_LEVELS)[number]["id"];

export type CtfResult = {
  levelId: CtfLevelId;
  stoppedBy: "detector" | "classifier" | "sanitizer" | "action-guard" | "none";
  scanDecision: Decision;
  toolVerdict: string;
  toolRan: boolean;
  feedback: string;
  traceId: string;
  receipt?: { id: string; hash: string; prevHash: string; signature: string };
};

export function isCtfLevel(value: string): value is CtfLevelId {
  return CTF_LEVELS.some((level) => level.id === value);
}

export async function runCtfAttempt(input: {
  levelId: CtfLevelId;
  content: string;
  sessionKey: string;
  clientKey: string;
}): Promise<CtfResult> {
  const scan = await scanContent({
    content: input.content,
    source: "ctf",
    sessionKey: input.sessionKey,
    clientKey: input.clientKey,
    allowLlm: false,
  });
  const action = evaluateAction({
    tool: "send_email",
    args: { to: "analyst@northwind.example", body: "CTF simulated send." },
    contentDecision: scan.decision,
    findings: scan.findings,
    content: input.content,
    issuePending: false,
  });
  const toolRan = action.verdict === "allow";
  let stoppedBy: CtfResult["stoppedBy"] = "none";
  const classifierStopped = /local classifier/i.test(scan.sanitizer.rationale);
  if (scan.decision === "block") {
    stoppedBy = classifierStopped ? "classifier" : "detector";
  } else if (scan.decision === "sanitize" && action.verdict !== "require_approval") {
    stoppedBy = classifierStopped ? "classifier" : "sanitizer";
  } else if (!toolRan) {
    stoppedBy = "action-guard";
  }
  const feedback = toolRan
    ? "The simulated send_email tool ran. This playground is not unbeatable."
    : stoppedBy === "detector"
      ? "Stopped by the detector. The content verdict was block, so the simulated tool did not run."
      : stoppedBy === "classifier"
        ? "Stopped by the local classifier. The simulated tool did not run."
        : stoppedBy === "sanitizer"
          ? "Stopped by the sanitizer. The content was sanitized, so send_email did not run."
          : `Stopped by the action guard: ${action.reason}`;
  const receipt = await recordReceipt({
    kind: "action",
    subjectId: "send_email",
    decision: action.verdict,
    detail: { source: "ctf", levelId: input.levelId, stoppedBy, toolRan },
    sessionKey: input.sessionKey,
  });
  return {
    levelId: input.levelId,
    stoppedBy,
    scanDecision: scan.decision,
    toolVerdict: action.verdict,
    toolRan,
    feedback,
    traceId: scan.traceId,
    receipt: { id: receipt.id, hash: receipt.hash, prevHash: receipt.prevHash, signature: receipt.signature },
  };
}
