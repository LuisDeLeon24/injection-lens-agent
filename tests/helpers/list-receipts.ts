import { listPersistedReceipts } from "../../src/lib/persist";

async function main() {
  const limit = Number(process.argv[2] ?? "500");
  const receipts = await listPersistedReceipts(limit);
  process.stdout.write(
    JSON.stringify(
      receipts.map((receipt) => ({
        id: receipt.id,
        subjectId: receipt.subjectId,
        createdAt: receipt.createdAt,
      })),
    ),
  );
}

void main().then(() => process.exit(0));
