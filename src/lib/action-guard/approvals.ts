import { randomUUID } from "node:crypto";
import { loadApproval, persistApproval, persistenceMode } from "../persist";

type Approval = {
  id: string;
  tool: string;
  used: boolean;
  createdAt: string;
};

const state = globalThis as unknown as { actionApprovals?: Map<string, Approval> };

function store(): Map<string, Approval> {
  state.actionApprovals ??= new Map();
  return state.actionApprovals;
}

export function issueApproval(tool: string): string {
  const id = randomUUID();
  store().set(id, { id, tool, used: false, createdAt: new Date().toISOString() });
  return id;
}

export async function persistIssuedApproval(id: string): Promise<void> {
  const approval = store().get(id);
  if (!approval || persistenceMode() === "memory") {
    return;
  }
  await persistApproval(approval);
}

export function consumeApproval(id: string, tool?: string): boolean {
  const approval = store().get(id);
  if (!approval || approval.used) {
    return false;
  }
  if (tool && approval.tool !== tool) {
    return false;
  }
  approval.used = true;
  return true;
}

export async function consumeStoredApproval(id: string, tool?: string): Promise<boolean> {
  if (!store().has(id) && persistenceMode() !== "memory") {
    const stored = await loadApproval(id);
    if (stored) {
      store().set(stored.id, stored);
    }
  }
  const consumed = consumeApproval(id, tool);
  const approval = store().get(id);
  if (consumed && approval && persistenceMode() !== "memory") {
    await persistApproval(approval);
  }
  return consumed;
}

export function resetApprovals(): void {
  store().clear();
}
