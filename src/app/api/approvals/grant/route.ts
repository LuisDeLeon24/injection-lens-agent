import { denyStoredApproval, grantStoredApproval, loadStoredApproval } from "@/lib/action-guard/approvals";
import { approvalMode } from "@/lib/approval-mode";
import { approverCredentialMatches, approverEnabled, readApproverCredential } from "@/lib/approver";
import { enforceRateLimit, failClosedError, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { recordReceipt } from "@/lib/receipts";
import { grantRequestSchema } from "@/lib/schemas";
import { ensureSession, readSessionId, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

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
  const parsed = grantRequestSchema.safeParse(parsedBody.body);
  if (!parsed.success) {
    return jsonError("Invalid grant request", 400, { issues: parsed.error.issues });
  }

  const session = ensureSession(request);
  try {
  const presented = readApproverCredential(request);
  const tokenGrant = approverCredentialMatches(presented);
  if (presented !== "" && !tokenGrant) {
    return withSessionCookie(jsonError("Approver authentication failed", 401), session.setCookie);
  }
  if (presented !== "" && !approverEnabled()) {
    return withSessionCookie(jsonError("Approver endpoint is disabled", 503), session.setCookie);
  }

  const pending = await loadStoredApproval(parsed.data.pendingId);
  if (!pending) {
    return withSessionCookie(jsonError("Pending approval not found", 404), session.setCookie);
  }

  if (!tokenGrant && approvalMode() === "strict") {
    return withSessionCookie(
      jsonError("Strict approval mode requires APPROVER_TOKEN", 401),
      session.setCookie,
    );
  }

  const grantedBy = tokenGrant ? "approver-token" : "demo-session";
  if (!tokenGrant && readSessionId(request) === null) {
    return withSessionCookie(jsonError("Approval requires a demo session grant or APPROVER_TOKEN", 401), session.setCookie);
  }

  if (parsed.data.decision === "deny") {
    const denied = await denyStoredApproval(
      parsed.data.pendingId,
      grantedBy === "demo-session" ? session.sessionKey : null,
    );
    if (!denied) {
      return withSessionCookie(jsonError("Pending approval cannot be denied", 409), session.setCookie);
    }
    const receipt = await recordReceipt({
      kind: "approval",
      subjectId: denied.tool,
      decision: "deny",
      detail: { pendingId: denied.id, approvedBy: grantedBy },
      sessionKey: session.sessionKey,
    });
    return withSessionCookie(
      Response.json({ granted: false, denied: true, pendingId: denied.id, receipt }),
      session.setCookie,
    );
  }

  const granted = await grantStoredApproval(
    parsed.data.pendingId,
    grantedBy,
    grantedBy === "demo-session" ? session.sessionKey : null,
  );
  if (!granted) {
    return withSessionCookie(jsonError("Pending approval cannot be granted", 409), session.setCookie);
  }

  const receipt = await recordReceipt({
    kind: "approval",
    subjectId: granted.tool,
    decision: "granted",
    detail: {
      pendingId: granted.id,
      approvedBy: grantedBy,
      grantLabel:
        grantedBy === "demo-session"
          ? "Demo grant for simulated tools; not verified human approval"
          : "Approver token grant",
    },
    sessionKey: session.sessionKey,
  });

  return withSessionCookie(
    Response.json({
      granted: true,
      pendingId: granted.id,
      approvedBy: grantedBy,
      grantLabel:
        grantedBy === "demo-session"
          ? "Demo grant for simulated tools; not verified human approval"
          : "Approver token grant",
      receipt,
    }),
    session.setCookie,
  );
  } catch (error) {
    return withSessionCookie(failClosedError(error, "approval grant failed"), session.setCookie);
  }
}
