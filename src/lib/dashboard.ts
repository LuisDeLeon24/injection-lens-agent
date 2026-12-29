import { listStoredReceipts } from "./receipts";
import { spendSnapshot } from "./spend";
import { listTraces } from "./store";
import type { Decision, FindingCategory, ScanTrace } from "./types";

export type DashboardDecision = {
  id: string;
  createdAt: string;
  decision: Decision;
  riskScore: number;
  source: string;
  latencyMs: number;
};

export type DashboardSnapshot = {
  empty: boolean;
  aggregates: {
    decisions: Record<Decision, number>;
    blocksByType: Partial<Record<FindingCategory, number>>;
    toolsHeldForApproval: number;
    spend: { spentUsd: number; budgetUsd: number; calls: number };
    latency: { samples: number; p50Ms: number | null; p95Ms: number | null };
  };
  session: {
    recentDecisions: DashboardDecision[];
    heldTools: Array<{ tool: string; createdAt: string }>;
  };
};

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

function publicDecision(trace: ScanTrace): DashboardDecision {
  return {
    id: trace.id,
    createdAt: trace.createdAt,
    decision: trace.decision,
    riskScore: trace.riskScore,
    source: trace.source,
    latencyMs: trace.totalLatencyMs,
  };
}

export async function buildDashboard(sessionKey: string): Promise<DashboardSnapshot> {
  const traces = (await listTraces()).filter((trace) => trace.source !== "ctf");
  const receipts = await listStoredReceipts();
  const decisions: Record<Decision, number> = { allow: 0, sanitize: 0, block: 0 };
  const blocksByType: Partial<Record<FindingCategory, number>> = {};
  const latencies: number[] = [];

  for (const trace of traces) {
    decisions[trace.decision] += 1;
    latencies.push(trace.totalLatencyMs);
    if (trace.decision === "block") {
      for (const category of trace.findingCategories ?? []) {
        blocksByType[category] = (blocksByType[category] ?? 0) + 1;
      }
    }
  }

  const held = receipts.filter(
    (receipt) =>
      receipt.kind === "action" &&
      receipt.decision === "require_approval" &&
      receipt.detail.source !== "ctf",
  );
  const spend = await spendSnapshot();
  const ownTraces = traces.filter((trace) => trace.sessionKey === sessionKey).slice(0, 12);
  const ownHeld = held
    .map((receipt, index) => ({ receipt, index }))
    .filter((item) => item.receipt.sessionKey === sessionKey)
    .sort((left, right) => {
      const byTime = right.receipt.createdAt.localeCompare(left.receipt.createdAt);
      return byTime !== 0 ? byTime : right.index - left.index;
    })
    .slice(0, 12)
    .map((item) => ({ tool: item.receipt.subjectId, createdAt: item.receipt.createdAt }));

  return {
    empty: traces.length === 0 && receipts.length === 0,
    aggregates: {
      decisions,
      blocksByType,
      toolsHeldForApproval: held.length,
      spend: { spentUsd: spend.spentUsd, budgetUsd: spend.budgetUsd, calls: spend.calls },
      latency: {
        samples: latencies.length,
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
      },
    },
    session: {
      recentDecisions: ownTraces.map(publicDecision),
      heldTools: ownHeld,
    },
  };
}
