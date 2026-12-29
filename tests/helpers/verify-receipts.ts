import { loadReceiptSnapshot, verifyReceiptChain } from "../../src/lib/receipts";

async function main() {
  const snapshot = await loadReceiptSnapshot();
  const verification = verifyReceiptChain(snapshot.receipts, snapshot.head);
  process.stdout.write(
    JSON.stringify({ ok: verification.ok, reason: verification.reason, count: snapshot.receipts.length }),
  );
}

void main().then(() => process.exit(0));
