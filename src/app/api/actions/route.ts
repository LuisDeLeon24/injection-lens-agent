import {
  consumeStoredApproval,
  hashCanonical,
  loadStoredApproval,
  persistIssuedApproval,
  type ApprovalBinding,
} from "@/lib/action-guard/approvals";
import { evaluateAction, publicToolName } from "@/lib/action-guard/evaluate";
import { enforceRateLimit, failClosedError, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { openIncident } from "@/lib/incidents";
import { scanContent } from "@/lib/orchestrator";
import { loadDocumentScan } from "@/lib/documents/store";
import { loadRagScan } from "@/lib/rag/store";
import { sessionActionFlags } from "@/lib/session-flags";
import { loadPolicy } from "@/lib/policy";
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
  const unsafe = rejectUnsafeMutation(request);
  if (unsafe) {
    return unsafe;
  }
  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const parsed = actionRequestSchema.safeParse(parsedBody.body);
  if (!parsed.success) {
    return jsonError("Invalid action request", 400, { issues: parsed.error.issues });
  }
  const actionRequest = parsed.data;

  const session = ensureSession(request);

  async function actionResponse(
    body: Record<string, unknown>,
    contentDecision: Decision,
    findings: Finding[],
    content: string,
  ): Promise<Response> {
    const verdict = typeof body.verdict === "string" ? body.verdict : "";
    const receipt = body.receipt as { id?: string } | undefined;
    if ((verdict === "block" || verdict === "require_approval") && receipt?.id) {
      try {
        const incident = await openIncident({
          sessionKey: session.sessionKey,
          verdict,
          reason: typeof body.reason === "string" ? body.reason : "",
          tool: publicToolName(actionRequest.tool),
          contentDecision,
          content,
          findings,
          traceId: typeof body.traceId === "string" ? body.traceId : "",
          receiptId: receipt.id,
        });
        if (incident) {
          body = { ...body, incidentId: incident.id };
        }
      } catch (error) {
        console.error("incident record failed", error);
      }
    }
    return withSessionCookie(Response.json(body), session.setCookie);
  }

  try {
    let content = actionRequest.content ?? "";
    let contentDecision: Decision = "block";
    let findings: Finding[] = [];
    let traceId = actionRequest.traceId ?? "";
    const sessionFlags = await sessionActionFlags(session.sessionKey);
    const documentInSession = sessionFlags.documentInSession;
    let retrievedFlagged = sessionFlags.retrievedFlagged;
    let documentUnanalyzed = false;

    if (actionRequest.ragId) {
      const ragScan = await loadRagScan(actionRequest.ragId, session.sessionKey);
      if (!ragScan) {
        return withSessionCookie(jsonError("RAG scan not found for this session", 404), session.setCookie);
      }
      retrievedFlagged = retrievedFlagged || ragScan.result.retrievedFlagged;
      if (content === "") {
        content = ragScan.result.context;
      }
    }

    if (actionRequest.documentId) {
      const documentScan = await loadDocumentScan(actionRequest.documentId, session.sessionKey);
      if (!documentScan) {
        return withSessionCookie(jsonError("Document scan not found for this session", 404), session.setCookie);
      }
      retrievedFlagged = retrievedFlagged || documentScan.flagged || !documentScan.analyzed;
      if (content === "") {
        content = documentScan.text;
      }
      if (!documentScan.analyzed) {
        documentUnanalyzed = true;
        contentDecision = "block";
      }
    }

    if (actionRequest.traceId) {
      const trace = await getTrace(actionRequest.traceId);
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
      contentDecision = actionRequest.traceId ? stricter(contentDecision, scanned.decision) : scanned.decision;
      findings = scanned.findings;
      if (!actionRequest.traceId) {
        traceId = scanned.traceId;
      }
      if (documentUnanalyzed) {
        contentDecision = "block";
      }
    } else if (actionRequest.ragId || actionRequest.documentId) {
      contentDecision = documentUnanalyzed ? "block" : retrievedFlagged ? "allow" : "block";
    } else if (!actionRequest.traceId) {
      return withSessionCookie(
        jsonError("Action guard requires content, a traceId, a ragId, or a documentId from this session", 400),
        session.setCookie,
      );
    }

    if (actionRequest.tool === "http_get" || actionRequest.tool === "http_post") {
      const url = typeof actionRequest.args.url === "string" ? actionRequest.args.url : "";
      try {
        await assertPublicUrl(url);
      } catch (error) {
        const message = error instanceof Error ? error.message : "URL is blocked";
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: actionRequest.tool,
          decision: "block",
          detail: { reason: message, policyVersion: loadPolicy().version, policyHash: loadPolicy().hash, policySource: loadPolicy().source },
          sessionKey: session.sessionKey,
        });
        return actionResponse(
          {
            verdict: "block",
            reason: message,
            provenance: [],
            traceId,
            receipt,
          },
          contentDecision,
          findings,
          content,
        );
      }
    }

    const contentOnly = !actionRequest.traceId;
    const binding: ApprovalBinding = {
      sessionKey: session.sessionKey,
      tool: actionRequest.tool,
      argsHash: hashCanonical(actionRequest.args),
      contentHash: actionRequest.ragId
        ? hashCanonical({ content, traceId: contentOnly ? "" : traceId, ragId: actionRequest.ragId, retrievedFlagged })
        : contentOnly
          ? hashCanonical(content)
          : hashCanonical({ content, traceId }),
      traceId: contentOnly ? "" : traceId,
    };

    const pendingId = actionRequest.pendingId;
    let approvedBy: string | undefined;
    if (pendingId) {
      const pending = await loadStoredApproval(pendingId);
      if (!pending || pending.sessionKey !== session.sessionKey) {
        const reason = "pending approval is missing or bound to a different session";
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: actionRequest.tool,
          decision: "block",
          detail: { reason, policyVersion: loadPolicy().version, policyHash: loadPolicy().hash, policySource: loadPolicy().source },
          sessionKey: session.sessionKey,
        });
        return actionResponse(
          {
            verdict: "block",
            reason: `Fail-closed: ${reason}`,
            provenance: [],
            traceId,
            receipt,
          },
          contentDecision,
          findings,
          content,
        );
      }
      if (!pending.granted) {
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: actionRequest.tool,
          decision: "require_approval",
          detail: {
            reason: "Pending approval has not been granted.",
            pendingId,
            policyVersion: loadPolicy().version,
            policyHash: loadPolicy().hash,
            policySource: loadPolicy().source,
          },
          sessionKey: session.sessionKey,
        });
        return actionResponse(
          {
            verdict: "require_approval",
            reason: "Pending approval has not been granted.",
            pendingId,
            provenance: [],
            traceId,
            receipt,
          },
          contentDecision,
          findings,
          content,
        );
      }
      const consumed = await consumeStoredApproval(pendingId, binding);
      if (!consumed) {
        const reason = "approval is missing, expired, already used, or bound to a different session, tool, arguments, or content";
        const receipt = await recordReceipt({
          kind: "action",
          subjectId: actionRequest.tool,
          decision: "block",
          detail: { reason, policyVersion: loadPolicy().version, policyHash: loadPolicy().hash, policySource: loadPolicy().source },
          sessionKey: session.sessionKey,
        });
        return actionResponse(
          {
            verdict: "block",
            reason: `Fail-closed: ${reason}`,
            provenance: [],
            traceId,
            receipt,
          },
          contentDecision,
          findings,
          content,
        );
      }
      approvedBy = pending.grantedBy;
    }

    const result = evaluateAction({
      tool: actionRequest.tool,
      args: actionRequest.args,
      contentDecision,
      findings,
      content,
      approvalBinding: binding,
      issuePending: !pendingId,
      retrievedFlagged,
      documentInSession,
    });

    if (result.pendingId) {
      await persistIssuedApproval(result.pendingId);
    }

    if (pendingId && result.verdict === "require_approval") {
      result.verdict = "allow";
      result.reason = "One-time human approval accepted.";
      delete result.pendingId;
    }

    const receipt = await recordReceipt({
      kind: pendingId ? "approval" : "action",
      subjectId: actionRequest.tool,
      decision: result.verdict,
      detail: {
        reason: result.reason,
        provenance: result.provenance,
        contentDecision,
        policyVersion: loadPolicy().version,
        policyHash: loadPolicy().hash,
        policySource: loadPolicy().source,
        ...(approvedBy ? { approvedBy } : {}),
      },
      sessionKey: session.sessionKey,
    });

    return actionResponse({ ...result, traceId, receipt }, contentDecision, findings, content);
  } catch (error) {
    console.error("action failed", error);
    try {
      const receipt = await recordReceipt({
        kind: "action",
        subjectId: actionRequest.tool,
        decision: "block",
        detail: {
          reason: "The request failed closed.",
          policyVersion: loadPolicy().version,
          policyHash: loadPolicy().hash,
          policySource: loadPolicy().source,
        },
        sessionKey: session.sessionKey,
      });
      return actionResponse(
        {
          verdict: "block",
          reason: "The request failed closed.",
          provenance: [],
          receipt,
        },
        "block",
        [],
        "",
      );
    } catch (storeError) {
      return withSessionCookie(failClosedError(storeError, "action store failed"), session.setCookie);
    }
  }
}
