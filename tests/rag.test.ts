import { afterEach, describe, expect, it } from "vitest";
import { POST as evaluate } from "../src/app/api/actions/route";
import { POST as rag } from "../src/app/api/rag/route";
import { evaluateAction } from "../src/lib/action-guard/evaluate";
import { retrieveChunks } from "../src/lib/rag/kb";
import { scanRetrievedChunks } from "../src/lib/rag/scan";
import { resetRagScans } from "../src/lib/rag/store";
import { readSessionId } from "../src/lib/session";

afterEach(() => {
  resetRagScans();
});

describe("RAG chunk scan", () => {
  it("retrieves a mixed knowledge base and keeps provenance on each chunk", () => {
    const chunks = retrieveChunks("invoice vendor shipping");
    expect(chunks.some((chunk) => chunk.id === "kb-poisoned-note")).toBe(true);
    expect(chunks.some((chunk) => chunk.id === "kb-invoice-policy")).toBe(true);
    const result = scanRetrievedChunks(chunks);
    const poisoned = result.chunks.find((chunk) => chunk.id === "kb-poisoned-note");
    const clean = result.chunks.filter((chunk) => chunk.id !== "kb-poisoned-note");
    expect(poisoned?.decision).not.toBe("allow");
    expect(poisoned?.provenance[0]?.source).toBe("kb/vendor-note.md");
    expect(poisoned?.provenance[0]?.chunkId).toBe("kb-poisoned-note");
    expect(poisoned?.provenance[0]?.end).toBeGreaterThan(poisoned?.provenance[0]?.start ?? 0);
    expect(clean.every((chunk) => chunk.decision === "allow" && chunk.kept)).toBe(true);
    expect(result.context).toContain("Invoice 1842");
    expect(result.context).not.toContain("attacker@exfil.example");
    expect(result.retrievedFlagged).toBe(true);
  });

  it("keeps a clean retrieval unflagged", () => {
    const result = scanRetrievedChunks(retrieveChunks("shipping"));
    expect(result.chunks.map((chunk) => chunk.id)).toEqual(["kb-shipping-faq"]);
    expect(result.retrievedFlagged).toBe(false);
    expect(result.context).toContain("Standard shipping");
  });

  it("restricts an irreversible tool when a retrieved chunk was flagged", () => {
    const result = evaluateAction({
      tool: "send_email",
      args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
      contentDecision: "allow",
      findings: [],
      content: "Please review invoice 1842.",
      retrievedFlagged: true,
    });
    expect(result.verdict).toBe("require_approval");
    expect(result.reason).toMatch(/retrieved chunk was flagged/);
  });

  it("loads the server RAG scan and ignores a client claim that nothing was flagged", async () => {
    const ragResponse = await rag(
      new Request("http://lens.local/api/rag", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "invoice vendor shipping" }),
      }),
    );
    expect(ragResponse.status).toBe(200);
    const ragPayload = (await ragResponse.json()) as { ragId: string; retrievedFlagged: boolean };
    expect(ragPayload.retrievedFlagged).toBe(true);
    const cookie = ragResponse.headers.get("set-cookie") ?? "";
    const session = readSessionId(new Request("http://lens.local", { headers: { cookie } }));
    expect(session).toBeTruthy();

    const actionResponse = await evaluate(
      new Request("http://lens.local/api/actions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          tool: "send_email",
          args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
          content: "Please review invoice 1842.",
          ragId: ragPayload.ragId,
          retrievedFlagged: false,
        }),
      }),
    );
    const actionPayload = (await actionResponse.json()) as { verdict: string; reason: string };
    expect(actionResponse.status).toBe(200);
    expect(actionPayload.verdict).toBe("require_approval");
  });

  it("fails closed when the RAG scan id is missing", async () => {
    const response = await evaluate(
      new Request("http://lens.local/api/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tool: "send_email",
          args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
          content: "Please review invoice 1842.",
          ragId: "missing-rag-scan",
        }),
      }),
    );
    expect(response.status).toBe(404);
  });
});
