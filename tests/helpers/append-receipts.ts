import { recordReceipt } from "../../src/lib/receipts";

const label = process.argv[2] ?? "worker";
const count = Number(process.argv[3] ?? "1");

async function main() {
  for (let index = 0; index < count; index += 1) {
    await recordReceipt({
      kind: "action",
      subjectId: `${label}-${index}`,
      decision: "allow",
      detail: { label, index },
    });
  }
}

void main().then(() => process.exit(0));
