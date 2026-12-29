import { consumeStoredApproval, persistIssuedApproval } from "@/lib/action-guard/approvals";
import { evaluateAction } from "@/lib/action-guard/evaluate";
import { detect } from "@/lib/detector/engine";
import { enforceRateLimit, jsonError, readJsonBody } from "@/lib/http";
import { missingRecordMessage, recordReceipt } from "@/lib/receipts";
import { actionRequestSchema } from "@/lib/schemas";
import { ensureSession, withSessionCookie } from "@/lib/session";
import { getTrace } from "@/lib/store";
import type { Decision, Finding } from "@/lib/types";

export const maxDuration = 15;
export const runtime = "nodejs";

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
    let contentDecision: Decision = parsed.data.contentDecision ?? "allow";
    const findings: Finding[] = content ? detect(content).findings : [];

    if (parsed.data.traceId) {
      const trace = await getTrace(parsed.data.traceId);
      if (!trace || trace.sessionKey !== session.sessionKey) {
        return withSessionCookie(jsonError(missingRecordMessage("trace"), 404), session.setCookie);
      }
      contentDecision = trace.decision;
    }

    if (parsed.data.approvalId) {
      const consumed = await consumeStoredApproval(parsed.data.approvalId, parsed.data.tool);
      if (!consumed) {
        const reason = missingRecordMessage("approval");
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
