import { randomUUID } from "node:crypto";
import { loadPersistedDocumentScan, persistDocumentScan, persistenceMode } from "../persist";
import type { Decision, Finding } from "../types";

export type StoredDocumentScan = {
  id: string;
  sessionKey: string;
  createdAt: string;
  analyzed: boolean;
  flagged: boolean;
  decision: Decision | "not_analyzed";
  text: string;
  findings: Finding[];
  reason: string;
};

const memory = globalThis as unknown as { documentScanMemory?: Map<string, StoredDocumentScan> };

function store(): Map<string, StoredDocumentScan> {
  memory.documentScanMemory ??= new Map();
  return memory.documentScanMemory;
}

export function resetDocumentScans(): void {
  memory.documentScanMemory = new Map();
}

export async function saveDocumentScan(
  sessionKey: string,
  scan: Omit<StoredDocumentScan, "id" | "sessionKey" | "createdAt">,
): Promise<StoredDocumentScan> {
  const record: StoredDocumentScan = {
    id: randomUUID(),
    sessionKey,
    createdAt: new Date().toISOString(),
    ...scan,
  };
  store().set(record.id, record);
  if (persistenceMode() !== "memory") {
    await persistDocumentScan(record);
  }
  return record;
}

export async function loadDocumentScan(id: string, sessionKey: string): Promise<StoredDocumentScan | null> {
  const cached = store().get(id);
  if (cached) {
    return cached.sessionKey === sessionKey ? cached : null;
  }
  if (persistenceMode() === "memory") {
    return null;
  }
  const stored = await loadPersistedDocumentScan(id);
  if (!stored || stored.sessionKey !== sessionKey) {
    return null;
  }
  store().set(stored.id, stored);
  return stored;
}
