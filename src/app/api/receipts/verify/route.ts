import { jsonError } from "@/lib/http";
import {
  getStoredReceipt,
  listStoredReceipts,
  loadStoredReceiptHead,
  missingRecordMessage,
  verifyReceipt,
  verifyReceiptChain,
} from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = ensureSession(request);
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const receipt = await getStoredReceipt(id);
    if (!receipt || receipt.sessionKey !== session.sessionKey) {
      return withSessionCookie(jsonError(missingRecordMessage("receipt"), 404), session.setCookie);
    }
    return withSessionCookie(Response.json({ receipt, verification: verifyReceipt(receipt) }), session.setCookie);
  }
  const receipts = await listStoredReceipts();
  const head = await loadStoredReceiptHead();
  return withSessionCookie(
    Response.json({
      count: receipts.length,
      head,
      verification: verifyReceiptChain(receipts, head),
    }),
    session.setCookie,
  );
}
