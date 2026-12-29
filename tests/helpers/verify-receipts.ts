import { listStoredReceipts, loadStoredReceiptHead, verifyReceiptChain } from "../../src/lib/receipts";

async function main() {
  const receipts = await listStoredReceipts();
  const head = await loadStoredReceiptHead();
  const verification = verifyReceiptChain(receipts, head);
  process.stdout.write(JSON.stringify({ ok: verification.ok, reason: verification.reason, count: receipts.length }));
}

void main().then(() => process.exit(0));
