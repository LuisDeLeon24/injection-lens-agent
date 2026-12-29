import { jsonError } from "@/lib/http";
import { getReceipt, verifyReceipt } from "@/lib/receipts";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const receipt = getReceipt(id);
  if (!receipt) {
    return jsonError("Receipt not found", 404);
  }
  return Response.json({ receipt, verification: verifyReceipt(receipt) });
}
