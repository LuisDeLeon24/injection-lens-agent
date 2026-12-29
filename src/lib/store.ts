import { MAX_STORED_TRACES } from "./limits";
import { loadTrace, persistTrace, persistenceMode } from "./persist";
import type { ScanTrace } from "./types";

const memory = globalThis as unknown as { traceMemory?: Map<string, ScanTrace> };

function memoryStore(): Map<string, ScanTrace> {
  memory.traceMemory ??= new Map();
  return memory.traceMemory;
}

function onVercel(): boolean {
  return (process.env.VERCEL?.trim() ?? "") !== "";
}

export async function saveTrace(trace: ScanTrace): Promise<void> {
  memoryStore().set(trace.id, trace);
  if (memoryStore().size > MAX_STORED_TRACES) {
    const oldest = memoryStore().keys().next().value;
    if (oldest) {
      memoryStore().delete(oldest);
    }
  }
  if (persistenceMode() === "memory") {
    return;
  }
  try {
    await persistTrace(trace);
  } catch (error) {
    if (onVercel()) {
      throw error;
    }
  }
}

export async function getTrace(id: string): Promise<ScanTrace | null> {
  const cached = memoryStore().get(id);
  if (cached && persistenceMode() === "memory") {
    return cached;
  }
  if (persistenceMode() === "memory") {
    return cached ?? null;
  }
  try {
    const stored = await loadTrace(id);
    if (stored) {
      memoryStore().set(id, stored);
      return stored;
    }
  } catch (error) {
    if (onVercel()) {
      throw error;
    }
  }
  return cached ?? null;
}
