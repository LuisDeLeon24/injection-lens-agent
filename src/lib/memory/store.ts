import { MAX_MEMORY_ENTRIES, MEMORY_TTL_MS, MEMORY_WRITE_LIMIT, MEMORY_WRITE_WINDOW_MS } from "../limits";
import { loadMemoryEntry, persistMemoryEntry, persistenceMode } from "../persist";
import type { Decision } from "../types";
import { attackSignature, scopeKey, sourceHash } from "./signature";
import type { MemoryEntry } from "./types";

export type { MemoryEntry };

type WriteBucket = { count: number; resetAt: number };

const state = globalThis as unknown as {
  attackMemory?: Map<string, MemoryEntry>;
  attackMemoryWrites?: Map<string, WriteBucket>;
};

function memory(): Map<string, MemoryEntry> {
  state.attackMemory ??= new Map();
  return state.attackMemory;
}

function writes(): Map<string, WriteBucket> {
  state.attackMemoryWrites ??= new Map();
  return state.attackMemoryWrites;
}

function entryKey(scope: string, signature: string): string {
  return `${scopeKey(scope)}:${signature}`;
}

function onVercel(): boolean {
  return (process.env.VERCEL?.trim() ?? "") !== "";
}

export function resetAttackMemory(): void {
  state.attackMemory = new Map();
  state.attackMemoryWrites = new Map();
}

export function applyMemoryDecision(decision: Decision, matched: boolean): Decision {
  if (matched && decision === "allow") {
    return "sanitize";
  }
  return decision;
}

function allowWrite(scope: string, now: number): boolean {
  const key = scopeKey(scope);
  const current = writes().get(key);
  if (!current || current.resetAt <= now) {
    writes().set(key, { count: 1, resetAt: now + MEMORY_WRITE_WINDOW_MS });
    return true;
  }
  if (current.count >= MEMORY_WRITE_LIMIT) {
    return false;
  }
  current.count += 1;
  return true;
}

function evictScope(scope: string): void {
  const prefix = `${scopeKey(scope)}:`;
  const entries = [...memory().entries()].filter(([key]) => key.startsWith(prefix));
  if (entries.length <= MAX_MEMORY_ENTRIES) {
    return;
  }
  entries
    .sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt))
    .slice(0, entries.length - MAX_MEMORY_ENTRIES)
    .forEach(([key]) => memory().delete(key));
}

export async function rememberHighConfidenceBlock(input: {
  content: string;
  decision: Decision;
  confidence: string;
  riskScore: number;
  scope: string;
  source: string;
  now?: number;
}): Promise<boolean> {
  if (input.decision !== "block" || input.confidence !== "malicious" || input.riskScore < 50) {
    return false;
  }
  const now = input.now ?? Date.now();
  if (!allowWrite(input.scope, Date.now())) {
    return false;
  }
  const signature = attackSignature(input.content);
  const entry: MemoryEntry = {
    signature,
    scope: scopeKey(input.scope),
    decision: "block",
    riskScore: input.riskScore,
    sourceHash: sourceHash(input.source),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + MEMORY_TTL_MS).toISOString(),
  };
  memory().set(entryKey(input.scope, signature), entry);
  evictScope(input.scope);
  if (persistenceMode() !== "memory") {
    try {
      await persistMemoryEntry(entry);
    } catch (error) {
      if (onVercel()) {
        throw error;
      }
    }
  }
  return memory().has(entryKey(input.scope, signature));
}

export async function lookupMemory(content: string, scope: string, now = Date.now()): Promise<MemoryEntry | null> {
  const signature = attackSignature(content);
  const key = entryKey(scope, signature);
  let entry = memory().get(key) ?? null;
  if (!entry && persistenceMode() !== "memory") {
    try {
      entry = await loadMemoryEntry(scopeKey(scope), signature);
      if (entry) {
        memory().set(key, entry);
      }
    } catch (error) {
      if (onVercel()) {
        throw error;
      }
    }
  }
  if (!entry) {
    return null;
  }
  if (Date.parse(entry.expiresAt) <= now) {
    memory().delete(key);
    return null;
  }
  return entry;
}
