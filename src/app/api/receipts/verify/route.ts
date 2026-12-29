import { jsonError } from "@/lib/http";
import { getReceipt, listReceipts, verifyReceipt, verifyReceiptChain } from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = ensureSession(request);
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const receipt = getReceipt(id);
    if (!receipt || receipt.sessionKey !== session.sessionKey) {
      return withSessionCookie(jsonError("Receipt not found", 404), session.setCookie);
    }
    return withSessionCookie(Response.json({ receipt, verification: verifyReceipt(receipt) }), session.setCookie);
  }
  const receipts = listReceipts();
  return withSessionCookie(
    Response.json({
      count: receipts.length,
      verification: verifyReceiptChain(receipts),
    }),
    session.setCookie,
  );
}
