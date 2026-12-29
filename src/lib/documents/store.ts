import { randomUUID } from "node:crypto";
import {
  loadDocumentSessionFlag,
  loadPersistedDocumentScan,
  persistDocumentScan,
  persistDocumentSessionFlag,
  persistenceMode,
} from "../persist";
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

const memory = globalThis as unknown as {
  documentScanMemory?: Map<string, StoredDocumentScan>;
  documentSessionFlags?: Set<string>;
};

function store(): Map<string, StoredDocumentScan> {
  memory.documentScanMemory ??= new Map();
  return memory.documentScanMemory;
}

function sessionFlags(): Set<string> {
  memory.documentSessionFlags ??= new Set();
  return memory.documentSessionFlags;
}

export function resetDocumentScans(): void {
  memory.documentScanMemory = new Map();
  memory.documentSessionFlags = new Set();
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
  if (record.flagged || !record.analyzed) {
    sessionFlags().add(sessionKey);
  }
  if (persistenceMode() !== "memory") {
    await persistDocumentScan(record);
    if (record.flagged || !record.analyzed) {
      await persistDocumentSessionFlag(sessionKey);
    }
  }
  return record;
}

export async function sessionHasFlaggedDocument(sessionKey: string): Promise<boolean> {
  if (sessionFlags().has(sessionKey)) {
    return true;
  }
  if (persistenceMode() === "memory") {
    return false;
  }
  const flagged = await loadDocumentSessionFlag(sessionKey);
  if (flagged) {
    sessionFlags().add(sessionKey);
  }
  return flagged;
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
