import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  scans: new Map<string, unknown>(),
  flags: new Set<string>(),
}));

vi.mock("../src/lib/persist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/persist")>();
  return {
    ...actual,
    persistenceMode: () => "postgres" as const,
    persistRagScan: async (record: { id: string }) => {
      shared.scans.set(record.id, record);
    },
    loadPersistedRagScan: async (id: string) => shared.scans.get(id) ?? null,
    persistRagSessionFlag: async (sessionKey: string) => {
      shared.flags.add(sessionKey);
    },
    loadRagSessionFlag: async (sessionKey: string) => shared.flags.has(sessionKey),
  };
});

import {
  clearRagMemoryCache,
  loadRagScan,
  saveRagScan,
  sessionHasFlaggedRetrieval,
} from "../src/lib/rag/store";

describe("RAG persistence", () => {
  beforeEach(() => {
    shared.scans.clear();
    shared.flags.clear();
    clearRagMemoryCache();
  });

  it("loads a RAG scan and session flag from the shared store after the local cache is cleared", async () => {
    const saved = await saveRagScan("session-a", "shipping", {
      chunks: [],
      context: "Standard shipping takes 3 to 5 business days.",
      retrievedFlagged: true,
      kept: 1,
      dropped: 0,
      sanitized: 0,
    });
    clearRagMemoryCache();
    const loaded = await loadRagScan(saved.id, "session-a");
    expect(loaded?.result.context).toContain("Standard shipping");
    expect(await sessionHasFlaggedRetrieval("session-a")).toBe(true);
    expect(await loadRagScan(saved.id, "session-b")).toBeNull();
  });
});
