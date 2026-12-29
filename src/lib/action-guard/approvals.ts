import { randomUUID } from "node:crypto";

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

export function resetApprovals(): void {
  store().clear();
}
