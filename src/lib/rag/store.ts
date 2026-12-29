import { randomUUID } from "node:crypto";
import type { RagScanResult } from "./scan";

export type StoredRagScan = {
  id: string;
  sessionKey: string;
  query: string;
  createdAt: string;
  result: RagScanResult;
};

const MAX_RAG_SCANS = 200;
const memory = globalThis as unknown as { ragScanMemory?: Map<string, StoredRagScan> };

function store(): Map<string, StoredRagScan> {
  memory.ragScanMemory ??= new Map();
  return memory.ragScanMemory;
}

export function saveRagScan(sessionKey: string, query: string, result: RagScanResult): StoredRagScan {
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
  return record;
}

export function loadRagScan(id: string, sessionKey: string): StoredRagScan | null {
  const record = store().get(id);
  if (!record || record.sessionKey !== sessionKey) {
    return null;
  }
  return record;
}

export function resetRagScans(): void {
  store().clear();
}
