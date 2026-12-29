import { randomUUID } from "node:crypto";
import {
  loadPersistedRagScan,
  loadRagSessionFlag,
  persistRagScan,
  persistRagSessionFlag,
  persistenceMode,
} from "../persist";
import type { RagScanResult } from "./scan";

export type StoredRagScan = {
  id: string;
  sessionKey: string;
  query: string;
  createdAt: string;
  result: RagScanResult;
};

const MAX_RAG_SCANS = 200;
const memory = globalThis as unknown as {
  ragScanMemory?: Map<string, StoredRagScan>;
  ragSessionFlags?: Set<string>;
};

function store(): Map<string, StoredRagScan> {
  memory.ragScanMemory ??= new Map();
  return memory.ragScanMemory;
}

function sessionFlags(): Set<string> {
  memory.ragSessionFlags ??= new Set();
  return memory.ragSessionFlags;
}

function onVercel(): boolean {
  return (process.env.VERCEL?.trim() ?? "") !== "";
}

export async function saveRagScan(sessionKey: string, query: string, result: RagScanResult): Promise<StoredRagScan> {
  const record: StoredRagScan = {
    id: randomUUID(),
    sessionKey,
    query,
    createdAt: new Date().toISOString(),
    result,
  };
  store().set(record.id, record);
  if (store().size > MAX_RAG_SCANS) {
    const oldest = store().keys().next().value;
    if (oldest) {
      store().delete(oldest);
    }
  }
  if (result.retrievedFlagged) {
    sessionFlags().add(sessionKey);
  }
  if (persistenceMode() === "memory") {
    return record;
  }
  try {
    await persistRagScan(record);
    if (result.retrievedFlagged) {
      await persistRagSessionFlag(sessionKey);
    }
  } catch (error) {
    if (onVercel()) {
      throw error;
    }
  }
  return record;
}

export async function loadRagScan(id: string, sessionKey: string): Promise<StoredRagScan | null> {
  const cached = store().get(id);
  if (cached && cached.sessionKey === sessionKey) {
    return cached;
  }
  if (persistenceMode() === "memory") {
    return null;
  }
  try {
    const stored = await loadPersistedRagScan(id);
    if (!stored || stored.sessionKey !== sessionKey) {
      return null;
    }
    const record = stored as StoredRagScan;
    store().set(record.id, record);
    return record;
  } catch (error) {
    if (onVercel()) {
      throw error;
    }
    return null;
  }
}

export async function sessionHasFlaggedRetrieval(sessionKey: string): Promise<boolean> {
  if (sessionFlags().has(sessionKey)) {
    return true;
  }
  if (persistenceMode() === "memory") {
    return false;
  }
  try {
    const flagged = await loadRagSessionFlag(sessionKey);
    if (flagged) {
      sessionFlags().add(sessionKey);
    }
    return flagged;
  } catch (error) {
    if (onVercel()) {
      throw error;
    }
    return false;
  }
}

export function clearRagMemoryCache(): void {
  store().clear();
  sessionFlags().clear();
}

export function resetRagScans(): void {
  clearRagMemoryCache();
}
