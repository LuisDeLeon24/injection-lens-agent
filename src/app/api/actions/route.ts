import { consumeStoredApproval, hashCanonical, persistIssuedApproval, type ApprovalBinding } from "@/lib/action-guard/approvals";
import { evaluateAction } from "@/lib/action-guard/evaluate";
import { enforceRateLimit, jsonError, readJsonBody } from "@/lib/http";
import { scanContent } from "@/lib/orchestrator";
import { missingRecordMessage, recordReceipt } from "@/lib/receipts";
import { actionRequestSchema } from "@/lib/schemas";
import { ensureSession, withSessionCookie } from "@/lib/session";
import { assertPublicUrl } from "@/lib/ssrf";
import { getTrace } from "@/lib/store";
import type { Decision, Finding } from "@/lib/types";

export const maxDuration = 15;
export const runtime = "nodejs";

function stricter(left: Decision, right: Decision): Decision {
  const rank = { allow: 0, sanitize: 1, block: 2 } as const;
  return rank[left] >= rank[right] ? left : right;
}

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const parsed = actionRequestSchema.safeParse(parsedBody.body);
  if (!parsed.success) {
    return jsonError("Invalid action request", 400, { issues: parsed.error.issues });
  }

  const session = ensureSession(request);

  try {
    const content = parsed.data.content ?? "";
    let contentDecision: Decision = "block";
    let findings: Finding[] = [];
    let traceId = parsed.data.traceId ?? "";

    if (parsed.data.traceId) {
      const trace = await getTrace(parsed.data.traceId);
      if (!trace || trace.sessionKey !== session.sessionKey) {
        return withSessionCookie(jsonError(missingRecordMessage("trace"), 404), session.setCookie);
      }
      contentDecision = trace.decision;
    }

    if (content !== "") {
      const scanned = await scanContent({
        content,
        source: "action-guard",
        sessionKey: session.sessionKey,
        allowLlm: false,
      });
      contentDecision = parsed.data.traceId ? stricter(contentDecision, scanned.decision) : scanned.decision;
      findings = scanned.findings;
      if (!parsed.data.traceId) {
        traceId = scanned.traceId;
      }
    } else if (!parsed.data.traceId) {
      return withSessionCookie(jsonError("Action guard requires content or a traceId from this session", 400), session.setCookie);
    }

    if (parsed.data.tool === "http_get" || parsed.data.tool === "http_post") {
      const url = typeof parsed.data.args.url === "string" ? parsed.data.args.url : "";
      try {
        await assertPublicUrl(url);
      } catch (error) {
        const message = error instanceof Error ? error.message : "URL is blocked";
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: parsed.data.tool,
          decision: "block",
          detail: { reason: message },
          sessionKey: session.sessionKey,
        });
        return withSessionCookie(
          Response.json({
            verdict: "block",
            reason: message,
            provenance: [],
            receipt,
          }),
          session.setCookie,
        );
      }
    }

    const binding: ApprovalBinding = {
      sessionKey: session.sessionKey,
      tool: parsed.data.tool,
      argsHash: hashCanonical(parsed.data.args),
      contentHash: hashCanonical({ content, traceId }),
      traceId,
    };

    if (parsed.data.approvalId) {
      const consumed = await consumeStoredApproval(parsed.data.approvalId, binding);
      if (!consumed) {
        const reason = "approval is missing, expired, already used, or bound to a different session, tool, arguments, or content";
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: parsed.data.tool,
          decision: "block",
          detail: { reason },
          sessionKey: session.sessionKey,
        });
        return withSessionCookie(
          Response.json({
            verdict: "block",
            reason: `Fail-closed: ${reason}`,
            provenance: [],
            receipt,
          }),
          session.setCookie,
        );
      }
    }

    const result = evaluateAction({
      tool: parsed.data.tool,
      args: parsed.data.args,
      contentDecision,
      findings,
      content,
      approvalBinding: binding,
    });

    if (result.approvalId) {
      await persistIssuedApproval(result.approvalId);
    }

    if (parsed.data.approvalId && result.verdict === "require_approval") {
      result.verdict = "allow";
      result.reason = "One-time human approval accepted.";
      delete result.approvalId;
    }

    const receipt = await recordReceipt({
      kind: parsed.data.approvalId ? "approval" : "action",
      subjectId: parsed.data.tool,
      decision: result.verdict,
      detail: {
        reason: result.reason,
        provenance: result.provenance,
        contentDecision,
      },
      sessionKey: session.sessionKey,
    });

    return withSessionCookie(Response.json({ ...result, receipt }), session.setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action guard failed";
    const receipt = await recordReceipt({
      kind: "action",
      subjectId: parsed.data.tool,
      decision: "block",
      detail: { reason: `Fail-closed: ${message}` },
      sessionKey: session.sessionKey,
    });
    return withSessionCookie(
      Response.json({
        verdict: "block",
        reason: `Fail-closed: ${message}`,
        provenance: [],
        receipt,
      }),
      session.setCookie,
    );
  }
}
