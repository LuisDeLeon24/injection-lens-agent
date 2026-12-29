import { estimateCostUsd } from "./pricing";

const DEFAULT_BUDGET_USD = 1.5;

type Ledger = {
  spentUsd: number;
  calls: number;
};

const state = globalThis as unknown as { llmSpend?: Ledger };

function ledger(): Ledger {
  state.llmSpend ??= { spentUsd: 0, calls: 0 };
  return state.llmSpend;
}

export function budgetUsd(): number {
  const raw = Number(process.env.LLM_BUDGET_USD ?? DEFAULT_BUDGET_USD);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_BUDGET_USD;
}

export function spentUsd(): number {
  return ledger().spentUsd;
}

export function canSpend(estimatedUsd: number): boolean {
  return ledger().spentUsd + estimatedUsd <= budgetUsd();
}

export function recordSpend(model: string, promptTokens: number, completionTokens: number): number {
  const cost = estimateCostUsd(model, promptTokens, completionTokens);
  ledger().spentUsd += cost;
  ledger().calls += 1;
  return cost;
}

export function resetSpend(): void {
  state.llmSpend = { spentUsd: 0, calls: 0 };
}

export function spendSnapshot(): { spentUsd: number; budgetUsd: number; calls: number; remainingUsd: number } {
  const spent = ledger().spentUsd;
  const budget = budgetUsd();
  return {
    spentUsd: spent,
    budgetUsd: budget,
    calls: ledger().calls,
    remainingUsd: Math.max(0, budget - spent),
  };
}
