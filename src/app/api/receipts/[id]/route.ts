import { jsonError } from "@/lib/http";
import { getReceipt, verifyReceipt } from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = ensureSession(request);
  const { id } = await context.params;
  const receipt = getReceipt(id);
  if (!receipt || receipt.sessionKey !== session.sessionKey) {
    return withSessionCookie(jsonError("Receipt not found", 404), session.setCookie);
  }
  return withSessionCookie(Response.json({ receipt, verification: verifyReceipt(receipt) }), session.setCookie);
}
