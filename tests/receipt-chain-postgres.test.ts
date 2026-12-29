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

  it("keeps snapshot verification ok while receipts are being appended", async () => {
    const writers = Promise.all([runWorker("snap-a", 3), runWorker("snap-b", 3)]);
    const checks = Promise.all(Array.from({ length: 6 }, () => verifyInChild()));
    const [, results] = await Promise.all([writers, checks]);
    expect(results.every(Boolean)).toBe(true);
  }, 60_000);

  it("returns the newest receipts when a caller uses a small limit", async () => {
    const rows = await client.query<{ subject: string }>(
      "select payload->>'subjectId' as subject from receipts order by created_at asc",
    );
    expect(rows.rows.length).toBeGreaterThan(2);
    const listed = await listInChild(2);
    expect(listed).toHaveLength(2);
    expect(listed[0]?.createdAt.localeCompare(listed[1]?.createdAt ?? "")).toBeLessThanOrEqual(0);
    expect(listed.map((receipt) => receipt.subjectId)).toEqual(rows.rows.slice(-2).map((row) => row.subject));
    expect(listed.map((receipt) => receipt.subjectId)).not.toEqual(rows.rows.slice(0, 2).map((row) => row.subject));
  });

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

    const archived = await archiveInChild();
    expect(archived.archived).toBe(true);
    const archiveRows = await client.query<{ receipt_count: number; reason: string }>(
      "select receipt_count, reason from receipt_chain_archives where id = $1",
      [archived.id],
    );
    expect(archiveRows.rows[0]?.receipt_count).toBeGreaterThan(0);
    expect(archiveRows.rows[0]?.reason).toMatch(/manual archive/i);
    const remaining = await client.query<{ count: string }>("select count(*)::text as count from receipts");
    expect(remaining.rows[0]?.count).toBe("0");
    expect(await verifyInChild()).toBe(true);
  }, 60_000);
});

function archiveInChild(): Promise<{ archived: boolean; id: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "scripts/archive-broken-receipt-chain.ts"], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        RECEIPT_SIGNING_KEY: signingKey,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve(JSON.parse(text) as { archived: boolean; id: string });
      } else {
        reject(new Error(err || `archive exited ${code}`));
      }
    });
  });
}

function listInChild(limit: number): Promise<Array<{ subjectId: string; createdAt: string }>> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "tests/helpers/list-receipts.ts", String(limit)], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        RECEIPT_SIGNING_KEY: signingKey,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve(JSON.parse(text) as Array<{ subjectId: string; createdAt: string }>);
      } else {
        reject(new Error(`list receipts exited ${code}`));
      }
    });
  });
}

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
