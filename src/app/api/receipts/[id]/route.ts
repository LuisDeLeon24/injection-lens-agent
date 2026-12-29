import { enforceReadRateLimit, failClosedError, jsonError } from "@/lib/http";
import { getStoredReceipt, missingRecordMessage, verifyReceipt } from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const limited = enforceReadRateLimit(request);
  if (limited) {
    return limited;
  }
  const session = ensureSession(request);
  const { id } = await context.params;
  try {
    const receipt = await getStoredReceipt(id);
    if (!receipt || receipt.sessionKey !== session.sessionKey) {
      return withSessionCookie(jsonError(missingRecordMessage("receipt"), 404), session.setCookie);
    }
    return withSessionCookie(Response.json({ receipt, verification: verifyReceipt(receipt) }), session.setCookie);
  } catch (error) {
    return withSessionCookie(failClosedError(error, "receipt lookup failed"), session.setCookie);
  }
}
