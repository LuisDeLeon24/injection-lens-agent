import { randomUUID } from "node:crypto";
import pg from "pg";
import { databaseClientConfig } from "../src/lib/db-ssl.mjs";
import { emptyReceiptHead, verifyReceiptChain } from "../src/lib/receipts";
import type { AuditReceipt, ReceiptChainHead } from "../src/lib/receipts";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";

function receiptFromPayload(payload: AuditReceipt | string): AuditReceipt {
  return typeof payload === "string" ? (JSON.parse(payload) as AuditReceipt) : payload;
}

async function main(): Promise<void> {
  if (databaseUrl === "") {
    throw new Error("DATABASE_URL is required");
  }
  if ((process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") === "") {
    throw new Error("RECEIPT_SIGNING_KEY is required");
  }
  const client = new pg.Client(databaseClientConfig(databaseUrl));
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(7272742)");
    const receiptRows = await client.query<{ payload: AuditReceipt | string }>(
      "select payload from receipts order by created_at asc",
    );
    const headRows = await client.query<{ length: number; last_hash: string; signature: string }>(
      "select length, last_hash, signature from receipt_chain_head where id = 1 limit 1",
    );
    const receipts = receiptRows.rows.map((row) => receiptFromPayload(row.payload));
    const headRow = headRows.rows[0];
    const head: ReceiptChainHead | null = headRow
      ? { length: Number(headRow.length), lastHash: headRow.last_hash, signature: headRow.signature }
      : null;
    const verification = verifyReceiptChain(receipts, head);
    if (verification.ok) {
      throw new Error("Receipt chain is intact. Archive refused.");
    }
    if (receipts.length === 0 && !head) {
      throw new Error("There is no receipt chain to archive.");
    }
    const id = randomUUID();
    await client.query(
      `insert into receipt_chain_archives (id, reason, previous_head, receipt_count, receipts)
       values ($1, $2, $3::jsonb, $4, $5::jsonb)`,
      [
        id,
        `manual archive of a broken receipt chain: ${verification.reason}`,
        head ? JSON.stringify(head) : null,
        receipts.length,
        JSON.stringify(receipts),
      ],
    );
    const emptyHead = emptyReceiptHead();
    await client.query("delete from receipts");
    await client.query(
      `insert into receipt_chain_head (id, length, last_hash, signature)
       values (1, $1, $2, $3)
       on conflict (id) do update set length = excluded.length, last_hash = excluded.last_hash, signature = excluded.signature`,
      [emptyHead.length, emptyHead.lastHash, emptyHead.signature],
    );
    await client.query("commit");
    process.stdout.write(
      JSON.stringify({ archived: true, id, reason: verification.reason, receiptCount: receipts.length }) + "\n",
    );
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    await client.end();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "archive failed";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
