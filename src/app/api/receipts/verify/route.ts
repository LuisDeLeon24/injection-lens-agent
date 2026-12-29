import { jsonError } from "@/lib/http";
import {
  getStoredReceipt,
  loadReceiptSnapshot,
  missingRecordMessage,
  verifyReceipt,
  verifyReceiptChain,
} from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = ensureSession(request);
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (id) {
      const receipt = await getStoredReceipt(id);
      if (!receipt || receipt.sessionKey !== session.sessionKey) {
        return withSessionCookie(jsonError(missingRecordMessage("receipt"), 404), session.setCookie);
      }
      return withSessionCookie(Response.json({ receipt, verification: verifyReceipt(receipt) }), session.setCookie);
    }
    const snapshot = await loadReceiptSnapshot();
    return withSessionCookie(
      Response.json({
        count: snapshot.receipts.length,
        head: snapshot.head,
        verification: verifyReceiptChain(snapshot.receipts, snapshot.head),
      }),
      session.setCookie,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Receipt verification failed";
    return withSessionCookie(jsonError(`Fail-closed: the store is unavailable. ${message}`, 500), session.setCookie);
  }
}
