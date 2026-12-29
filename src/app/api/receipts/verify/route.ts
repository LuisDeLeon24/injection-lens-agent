import { jsonError } from "@/lib/http";
import { getReceipt, listReceipts, verifyReceipt, verifyReceiptChain } from "@/lib/receipts";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const receipt = getReceipt(id);
    if (!receipt) {
      return jsonError("Receipt not found", 404);
    }
    return Response.json({ receipt, verification: verifyReceipt(receipt) });
  }
  const receipts = listReceipts();
  return Response.json({
    count: receipts.length,
    verification: verifyReceiptChain(receipts),
    head: receipts.at(-1) ?? null,
  });
}
