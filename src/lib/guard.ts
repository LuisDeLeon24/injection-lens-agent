import {
  consumeStoredApproval,
  grantStoredApproval,
  hashCanonical,
  loadStoredApproval,
  persistIssuedApproval,
  type ApprovalBinding,
} from "./action-guard/approvals";
import { evaluateAction, type ActionResult } from "./action-guard/evaluate";
import { approverCredentialMatches } from "./approver";
import { scanContent } from "./orchestrator";
import { sessionActionFlags } from "./session-flags";
import type { ScanVerdict } from "./types";

export type GuardedToolRequest = {
  content: string;
  tool: string;
  args: Record<string, unknown>;
  source?: string;
  clientKey?: string;
  sessionKey?: string;
  pendingId?: string;
  allowLlm?: boolean;
  priorOutputFlagged?: boolean;
  alwaysRequireApproval?: boolean;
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
    const sessionKey = request.sessionKey ?? request.clientKey ?? "sdk";
    const sessionFlags = await sessionActionFlags(sessionKey);
    const binding: ApprovalBinding = {
      sessionKey,
      tool: request.tool,
      argsHash: hashCanonical(request.args),
      contentHash: hashCanonical(request.content),
      traceId: "",
    };
    let action = evaluateAction({
      tool: request.tool,
      args: request.args,
      contentDecision: scan.decision,
      findings: scan.findings,
      content: request.content,
      approvalBinding: binding,
      issuePending: !request.pendingId,
      retrievedFlagged: request.priorOutputFlagged === true || sessionFlags.retrievedFlagged,
      documentInSession: sessionFlags.documentInSession,
      alwaysRequireApproval: request.alwaysRequireApproval === true,
    });
    if (action.pendingId) {
      await persistIssuedApproval(action.pendingId);
    }
    if (request.pendingId) {
      if (action.verdict === "block") {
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
      const pending = await loadStoredApproval(request.pendingId);
      if (!pending?.granted) {
        return {
          scan: {
            traceId: scan.traceId,
            decision: scan.decision,
            riskScore: scan.riskScore,
            findings: scan.findings,
            safeText: scan.safeText,
            memoryHit: scan.memoryHit,
          },
          action: {
            verdict: "require_approval",
            reason: "Pending approval has not been granted.",
            pendingId: request.pendingId,
            provenance: action.provenance,
          },
          invoked: false,
        };
      }
      const consumed = await consumeStoredApproval(request.pendingId, binding);
      if (!consumed || action.verdict !== "require_approval") {
        return failClosed("approval is missing, expired, already used, or bound to a different call");
      }
      action = {
        verdict: "allow",
        reason: "One-time human approval accepted.",
        provenance: action.provenance,
      };
    }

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
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "unknown";
    console.error("guard failed", code);
    return failClosed("The request failed closed.");
  }
}

export async function grantPendingApproval(input: {
  pendingId: string;
  approverToken?: string;
  sessionKey?: string;
}): Promise<{ granted: boolean; approvedBy?: "demo-session" | "approver-token"; reason?: string }> {
  const token = input.approverToken?.trim() ?? "";
  if (token === "" || !approverCredentialMatches(token)) {
    return { granted: false, reason: "SDK and MCP grants require APPROVER_TOKEN" };
  }
  const granted = await grantStoredApproval(input.pendingId, "approver-token", null);
  return granted ? { granted: true, approvedBy: "approver-token" } : { granted: false, reason: "Pending approval cannot be granted" };
}
