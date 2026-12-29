import { sql } from "./db";
import { persistenceMode } from "./persist";
import { estimateCostUsd } from "./pricing";

const DEFAULT_BUDGET_USD = 1.5;

type Ledger = {
  spentUsd: number;
  calls: number;
};

const state = globalThis as unknown as { llmSpend?: Ledger; llmSpendLock?: Promise<void> };

function memoryLedger(): Ledger {
  state.llmSpend ??= { spentUsd: 0, calls: 0 };
  return state.llmSpend;
}

async function withMemoryLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const previous = state.llmSpendLock ?? Promise.resolve();
  let release: () => void = () => undefined;
  state.llmSpendLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

function redisConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
  if (url === "" || token === "") {
    return null;
  }
  return { url: url.replace(/\/$/, ""), token };
}

async function redisCommand(command: unknown[]): Promise<unknown> {
  const config = redisConfig();
  if (!config) {
    throw new Error("Redis is not configured");
  }
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!response.ok) {
    throw new Error(`Redis HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { result?: unknown };
  return payload.result;
}

export function budgetUsd(): number {
  const raw = Number(process.env.LLM_BUDGET_USD ?? DEFAULT_BUDGET_USD);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_BUDGET_USD;
}

export async function spentUsd(): Promise<number> {
  return (await spendSnapshot()).spentUsd;
}

export async function reserveSpend(estimatedUsd: number): Promise<boolean> {
  const amount = Number.isFinite(estimatedUsd) && estimatedUsd > 0 ? estimatedUsd : 0;
  const budget = budgetUsd();
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ spent_usd: number }>(
      `update llm_spend
       set spent_usd = spent_usd + $1, calls = calls + 1, updated_at = now()
       where id = 1 and spent_usd + $1 <= $2
       returning spent_usd`,
      [amount, budget],
    );
    return rows.length === 1;
  }
  if (mode === "redis") {
    const reserved = await redisCommand([
      "EVAL",
      "local spent = tonumber(redis.call('GET', KEYS[1]) or '0') local add = tonumber(ARGV[1]) local budget = tonumber(ARGV[2]) if spent + add > budget then return 0 end redis.call('INCRBYFLOAT', KEYS[1], ARGV[1]) redis.call('INCR', KEYS[2]) return 1",
      "2",
      "llm-spend",
      "llm-spend-calls",
      String(amount),
      String(budget),
    ]);
    return reserved === 1 || reserved === "1";
  }
  return withMemoryLock(() => {
    const ledger = memoryLedger();
    if (ledger.spentUsd + amount > budget) {
      return false;
    }
    ledger.spentUsd += amount;
    ledger.calls += 1;
    return true;
  });
}

export async function settleSpend(reservedUsd: number, actualUsd: number): Promise<void> {
  const reserved = Number.isFinite(reservedUsd) ? reservedUsd : 0;
  if (!Number.isFinite(actualUsd) || actualUsd <= 0) {
    return;
  }
  const actual = Math.min(actualUsd, reserved);
  const delta = actual - reserved;
  if (delta === 0) {
    return;
  }
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql("update llm_spend set spent_usd = greatest(0, spent_usd + $1), updated_at = now() where id = 1", [delta]);
    return;
  }
  if (mode === "redis") {
    await redisCommand(["INCRBYFLOAT", "llm-spend", String(delta)]);
    return;
  }
  await withMemoryLock(() => {
    const ledger = memoryLedger();
    ledger.spentUsd = Math.max(0, ledger.spentUsd + delta);
  });
}

export async function recordSpend(model: string, promptTokens: number, completionTokens: number): Promise<number> {
  const cost = estimateCostUsd(model, promptTokens, completionTokens);
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql("update llm_spend set spent_usd = spent_usd + $1, calls = calls + 1, updated_at = now() where id = 1", [cost]);
    return cost;
  }
  if (mode === "redis") {
    await redisCommand(["INCRBYFLOAT", "llm-spend", String(cost)]);
    await redisCommand(["INCR", "llm-spend-calls"]);
    return cost;
  }
  await withMemoryLock(() => {
    const ledger = memoryLedger();
    ledger.spentUsd += cost;
    ledger.calls += 1;
  });
  return cost;
}

export async function resetSpend(): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql("update llm_spend set spent_usd = 0, calls = 0, updated_at = now() where id = 1");
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", "llm-spend", "0"]);
    await redisCommand(["SET", "llm-spend-calls", "0"]);
    return;
  }
  state.llmSpend = { spentUsd: 0, calls: 0 };
}

export async function spendSnapshot(): Promise<{ spentUsd: number; budgetUsd: number; calls: number; remainingUsd: number }> {
  const budget = budgetUsd();
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ spent_usd: number; calls: number }>("select spent_usd, calls from llm_spend where id = 1");
    const spent = Number(rows[0]?.spent_usd ?? 0);
    return { spentUsd: spent, budgetUsd: budget, calls: Number(rows[0]?.calls ?? 0), remainingUsd: Math.max(0, budget - spent) };
  }
  if (mode === "redis") {
    const spent = Number((await redisCommand(["GET", "llm-spend"])) ?? 0);
    const calls = Number((await redisCommand(["GET", "llm-spend-calls"])) ?? 0);
    return { spentUsd: spent, budgetUsd: budget, calls, remainingUsd: Math.max(0, budget - spent) };
  }
  const spent = memoryLedger().spentUsd;
  return {
    spentUsd: spent,
    budgetUsd: budget,
    calls: memoryLedger().calls,
    remainingUsd: Math.max(0, budget - spent),
  };
}
