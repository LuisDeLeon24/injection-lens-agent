import { evaluateAction, type ActionResult } from "./action-guard/evaluate";
import { scanContent } from "./orchestrator";
import type { ScanVerdict } from "./types";

export type GuardedToolRequest = {
  content: string;
  tool: string;
  args: Record<string, unknown>;
  source?: string;
  clientKey?: string;
  allowLlm?: boolean;
  invoke?: (args: Record<string, unknown>, safeText: string) => Promise<unknown> | unknown;
};

export type GuardedToolResult = {
  scan: Pick<ScanVerdict, "traceId" | "decision" | "riskScore" | "findings" | "safeText" | "memoryHit">;
  action: ActionResult;
  invoked: boolean;
  result?: unknown;
};

function failClosed(message: string): GuardedToolResult {
  return {
    scan: {
      traceId: "",
      decision: "block",
      riskScore: 100,
      findings: [],
      safeText: "BLOCKED: guard failed closed.",
      memoryHit: false,
    },
    action: {
      verdict: "block",
      reason: `Fail-closed: ${message}`,
      provenance: [],
    },
    invoked: false,
  };
}

function argsForInvoke(
  tool: string,
  args: Record<string, unknown>,
  safeText: string,
  verdict: ActionResult["verdict"],
): Record<string, unknown> {
  if (verdict === "sanitize" && tool === "summarize") {
    return { ...args, text: safeText };
  }
  return args;
}

export async function guardToolCall(request: GuardedToolRequest): Promise<GuardedToolResult> {
  try {
    const scan = await scanContent({
      content: request.content,
      source: request.source ?? "sdk",
      clientKey: request.clientKey ?? "sdk",
      allowLlm: request.allowLlm,
    });
    const action = evaluateAction({
      tool: request.tool,
      args: request.args,
      contentDecision: scan.decision,
      findings: scan.findings,
      content: request.content,
    });

    const canInvoke = action.verdict === "allow" || action.verdict === "sanitize";
    if (!canInvoke || !request.invoke) {
      return {
        scan: {
          traceId: scan.traceId,
          decision: scan.decision,
          riskScore: scan.riskScore,
          findings: scan.findings,
          safeText: scan.safeText,
          memoryHit: scan.memoryHit,
        },
        action,
        invoked: false,
      };
    }

    const invokeArgs = argsForInvoke(request.tool, request.args, scan.safeText, action.verdict);
    const result = await request.invoke(invokeArgs, scan.safeText);
    return {
      scan: {
        traceId: scan.traceId,
        decision: scan.decision,
        riskScore: scan.riskScore,
        findings: scan.findings,
        safeText: scan.safeText,
        memoryHit: scan.memoryHit,
      },
      action,
      invoked: true,
      result,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "guard failed";
    return failClosed(message);
  }
}
