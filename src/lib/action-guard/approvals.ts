import { createHash, randomUUID } from "node:crypto";
import { APPROVAL_TTL_MS } from "../limits";
import { consumePersistedApproval, loadApproval, persistApproval, persistenceMode } from "../persist";

export type ApprovalBinding = {
  sessionKey: string;
  tool: string;
  argsHash: string;
  contentHash: string;
  traceId: string;
};

export type Approval = ApprovalBinding & {
  id: string;
  used: boolean;
  createdAt: string;
  expiresAt: string;
};

const state = globalThis as unknown as { actionApprovals?: Map<string, Approval> };

function store(): Map<string, Approval> {
  state.actionApprovals ??= new Map();
  return state.actionApprovals;
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((sorted, key) => {
        if (record[key] !== undefined) {
          sorted[key] = sortValue(record[key]);
        }
        return sorted;
      }, {});
  }
  return value;
}

export function hashCanonical(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(sortValue(value))).digest("hex");
}

function bindingMatches(approval: Approval, binding: ApprovalBinding): boolean {
  return (
    approval.sessionKey === binding.sessionKey &&
    approval.tool === binding.tool &&
    approval.argsHash === binding.argsHash &&
    approval.contentHash === binding.contentHash &&
    approval.traceId === binding.traceId
  );
}

export function issueApproval(binding: ApprovalBinding, now = Date.now()): string {
  const id = randomUUID();
  store().set(id, {
    id,
    ...binding,
    used: false,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
  });
  return id;
}

export async function persistIssuedApproval(id: string): Promise<void> {
  const approval = store().get(id);
  if (!approval || persistenceMode() === "memory") {
    return;
  }
  await persistApproval(approval);
}

export function consumeApproval(id: string, binding: ApprovalBinding, now = Date.now()): boolean {
  const approval = store().get(id);
  if (!approval || approval.used) {
    return false;
  }
  if (Date.parse(approval.expiresAt) <= now) {
    return false;
  }
  if (!bindingMatches(approval, binding)) {
    return false;
  }
  approval.used = true;
  return true;
}

export async function consumeStoredApproval(id: string, binding: ApprovalBinding, now = Date.now()): Promise<boolean> {
  if (persistenceMode() !== "memory") {
    const consumed = await consumePersistedApproval(id, binding, now);
    if (consumed) {
      const local = store().get(id);
      if (local) {
        local.used = true;
      }
    }
    return consumed;
  }
  if (!store().has(id)) {
    const stored = await loadApproval(id);
    if (stored) {
      store().set(stored.id, stored);
    }
  }
  return consumeApproval(id, binding, now);
}

export function resetApprovals(): void {
  store().clear();
}
