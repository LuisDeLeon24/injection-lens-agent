import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/persist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/persist")>();
  return {
    ...actual,
    persistenceMode: () => "postgres" as const,
    loadRagSessionFlag: async () => {
      throw new Error("shared store unavailable");
    },
  };
});

import { clearRagMemoryCache, sessionHasFlaggedRetrieval } from "../src/lib/rag/store";

describe("RAG session flag", () => {
  afterEach(() => {
    clearRagMemoryCache();
  });

  it("treats the session as flagged when the shared store read fails", async () => {
    expect(await sessionHasFlaggedRetrieval("session-store-down")).toBe(true);
  });
});
