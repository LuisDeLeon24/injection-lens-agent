import { createHash, randomUUID } from "node:crypto";
import { APPROVAL_TTL_MS } from "../limits";
import {
  consumePersistedApproval,
  grantPersistedApproval,
  loadApproval,
  persistApproval,
  persistenceMode,
} from "../persist";

export type ApprovalBinding = {
  sessionKey: string;
  tool: string;
  argsHash: string;
  contentHash: string;
  traceId: string;
};

export type GrantedBy = "demo-session" | "approver-token";

export type Approval = ApprovalBinding & {
  id: string;
  used: boolean;
  granted: boolean;
  grantedBy?: GrantedBy;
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
  const traceMatches = approval.traceId === "" || approval.traceId === binding.traceId;
  return (
    approval.sessionKey === binding.sessionKey &&
    approval.tool === binding.tool &&
    approval.argsHash === binding.argsHash &&
    approval.contentHash === binding.contentHash &&
    traceMatches
  );
}

export function issueApproval(binding: ApprovalBinding, now = Date.now()): string {
  const id = randomUUID();
  store().set(id, {
    id,
    ...binding,
    used: false,
    granted: false,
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

export function getApproval(id: string): Approval | null {
  return store().get(id) ?? null;
}

export async function loadStoredApproval(id: string): Promise<Approval | null> {
  const local = store().get(id);
  if (local || persistenceMode() === "memory") {
    return local ?? null;
  }
  const stored = await loadApproval(id);
  if (stored) {
    store().set(stored.id, stored);
  }
  return stored;
}

export function grantApproval(
  id: string,
  grantedBy: GrantedBy,
  sessionKey: string | null,
  now = Date.now(),
): Approval | null {
  const approval = store().get(id);
  if (!approval || approval.used || approval.granted) {
    return null;
  }
  if (Date.parse(approval.expiresAt) <= now) {
    return null;
  }
  if (grantedBy === "demo-session" && approval.sessionKey !== sessionKey) {
    return null;
  }
  approval.granted = true;
  approval.grantedBy = grantedBy;
  return approval;
}

export function denyApproval(id: string, sessionKey: string | null, now = Date.now()): Approval | null {
  const approval = store().get(id);
  if (!approval || approval.used || approval.granted) {
    return null;
  }
  if (Date.parse(approval.expiresAt) <= now) {
    return null;
  }
  if (sessionKey && approval.sessionKey !== sessionKey) {
    return null;
  }
  approval.used = true;
  return approval;
}

export async function denyStoredApproval(id: string, sessionKey: string | null, now = Date.now()): Promise<Approval | null> {
  await loadStoredApproval(id);
  const denied = denyApproval(id, sessionKey, now);
  if (denied && persistenceMode() !== "memory") {
    await persistApproval(denied);
  }
  return denied;
}

export async function grantStoredApproval(
  id: string,
  grantedBy: GrantedBy,
  sessionKey: string | null,
  now = Date.now(),
): Promise<Approval | null> {
  if (persistenceMode() !== "memory") {
    const granted = await grantPersistedApproval(id, grantedBy, sessionKey, now);
    if (granted) {
      store().set(granted.id, granted);
    }
    return granted;
  }
  await loadStoredApproval(id);
  const granted = grantApproval(id, grantedBy, sessionKey, now);
  return granted;
}

export function consumeApproval(id: string, binding: ApprovalBinding, now = Date.now()): boolean {
  const approval = store().get(id);
  if (!approval || approval.used || !approval.granted) {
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
  await loadStoredApproval(id);
  return consumeApproval(id, binding, now);
}

export function resetApprovals(): void {
  store().clear();
}
