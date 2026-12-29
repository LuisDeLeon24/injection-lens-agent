import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const databaseUrl = process.env.RECEIPT_CHAIN_POSTGRES_URL?.trim() ?? "";
const signingKey = "receipt-chain-test-key";

function runWorker(label: string, count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      ["tsx", "tests/helpers/append-receipts.ts", label, String(count)],
      {
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          RECEIPT_SIGNING_KEY: signingKey,
        },
        stdio: "inherit",
      },
    );
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`receipt worker ${label} exited ${code}`));
      }
    });
  });
}

describe.skipIf(databaseUrl === "")("shared receipt chain on Postgres", () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from receipts");
    await client.query("delete from receipt_chain_head");
  });

  afterAll(async () => {
    await client.end();
  });

  it("keeps one chain across concurrent instances and a restart", async () => {
    await Promise.all([runWorker("a", 4), runWorker("b", 4)]);
    await runWorker("restart", 2);
    const verify = spawn("npx", ["tsx", "tests/helpers/verify-receipts.ts"], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        RECEIPT_SIGNING_KEY: signingKey,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const output = await new Promise<string>((resolve, reject) => {
      let text = "";
      verify.stdout.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
      });
      verify.on("exit", (code) => {
        if (code === 0) {
          resolve(text);
        } else {
          reject(new Error(`verify exited ${code}: ${text}`));
        }
      });
    });
    const result = JSON.parse(output) as { ok: boolean; count: number; reason: string };
    expect(result.count).toBe(10);
    expect(result.ok).toBe(true);
  }, 60_000);

  it("fails verification after a receipt is tampered with, deleted, or reordered", async () => {
    const rows = await client.query<{ id: string; payload: { hash: string; prevHash: string; decision: string } }>(
      "select id, payload from receipts order by created_at asc",
    );
    expect(rows.rows.length).toBeGreaterThan(2);
    const target = rows.rows[1];
    if (!target) {
      throw new Error("missing receipt");
    }

    const tampered = { ...target.payload, decision: "tampered" };
    await client.query("update receipts set payload = $2::jsonb where id = $1", [target.id, JSON.stringify(tampered)]);
    expect(await verifyInChild()).toBe(false);
    await client.query("update receipts set payload = $2::jsonb where id = $1", [target.id, JSON.stringify(target.payload)]);

    await client.query("delete from receipts where id = $1", [target.id]);
    expect(await verifyInChild()).toBe(false);
    await client.query(
      "insert into receipts (id, created_at, kind, decision, payload) values ($1, now(), 'action', $2, $3::jsonb)",
      [target.id, target.payload.decision, JSON.stringify(target.payload)],
    );

    const first = rows.rows[0];
    const second = rows.rows[1];
    if (!first || !second) {
      throw new Error("missing receipts");
    }
    await client.query("update receipts set payload = $2::jsonb where id = $1", [
      first.id,
      JSON.stringify({ ...first.payload, prevHash: second.payload.hash }),
    ]);
    expect(await verifyInChild()).toBe(false);
  }, 60_000);
});

async function verifyInChild(): Promise<boolean> {
  const verify = spawn("npx", ["tsx", "tests/helpers/verify-receipts.ts"], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      RECEIPT_SIGNING_KEY: signingKey,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const output = await new Promise<string>((resolve, reject) => {
    let text = "";
    verify.stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    verify.on("exit", (code) => {
      if (code === 0) {
        resolve(text);
      } else {
        reject(new Error(`verify exited ${code}`));
      }
    });
  });
  return (JSON.parse(output) as { ok: boolean }).ok;
}
