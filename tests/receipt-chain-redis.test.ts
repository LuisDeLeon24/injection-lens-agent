import { afterEach, describe, expect, it, vi } from "vitest";

type RedisState = {
  values: Map<string, string>;
  lists: Map<string, string[]>;
};

const state: RedisState = { values: new Map(), lists: new Map() };

function handle(command: unknown[]): unknown {
  const [name, ...args] = command;
  if (name === "GET") {
    return state.values.get(String(args[0])) ?? null;
  }
  if (name === "SET") {
    state.values.set(String(args[0]), String(args[1]));
    return "OK";
  }
  if (name === "LPUSH") {
    const key = String(args[0]);
    const list = state.lists.get(key) ?? [];
    list.unshift(String(args[1]));
    state.lists.set(key, list);
    return list.length;
  }
  if (name === "LRANGE") {
    const list = state.lists.get(String(args[0])) ?? [];
    const end = Number(args[2]);
    return list.slice(Number(args[1]), end + 1);
  }
  if (name === "EVAL") {
    const expected = String(args[4]);
    const receipt = String(args[5]);
    const nextHead = String(args[6]);
    const id = String(args[7]);
    const current = state.values.get("receipt-head") ?? "";
    if (current !== expected) {
      return 0;
    }
    state.values.set(`receipt:${id}`, receipt);
    const list = state.lists.get("receipt-index") ?? [];
    list.unshift(id);
    state.lists.set("receipt-index", list);
    state.values.set("receipt-head", nextHead);
    return 1;
  }
  throw new Error(`unsupported redis command ${String(name)}`);
}

describe("shared receipt chain on Redis mock", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.RECEIPT_SIGNING_KEY;
    state.values.clear();
    state.lists.clear();
  });

  it("appends with compare-and-set and verifies from the shared mock store", async () => {
    delete process.env.DATABASE_URL;
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "token";
    process.env.RECEIPT_SIGNING_KEY = "redis-receipt-key";
    vi.stubGlobal("fetch", async (_url: string, init?: { body?: string }) => {
      const command = JSON.parse(init?.body ?? "[]") as unknown[];
      return Response.json({ result: handle(command) });
    });
    const receipts = await import("../src/lib/receipts");
    await receipts.recordReceipt({ kind: "scan", subjectId: "one", decision: "allow", detail: {} });
    await receipts.recordReceipt({ kind: "action", subjectId: "two", decision: "block", detail: {} });
    const stored = await receipts.listStoredReceipts();
    const head = await receipts.loadStoredReceiptHead();
    expect(receipts.verifyReceiptChain(stored, head).ok).toBe(true);
    expect(stored).toHaveLength(2);
  });
});
