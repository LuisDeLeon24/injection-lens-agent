import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { POST as documents } from "../src/app/api/documents/route";
import { guardToolCall } from "../src/lib/guard";
import { hashSession } from "../src/lib/session";
import { resetDocumentScans, saveDocumentScan } from "../src/lib/documents/store";
import { saveRagScan, resetRagScans } from "../src/lib/rag/store";
import { handleMcpMessage } from "../src/mcp/server";
import { runGuardedFrameworkTool, createGuardRun } from "../src/sdk/guarded-tool";
import { scanContent } from "../src/lib/orchestrator";
import { reserveSpend, resetSpend, settleSpend, spentUsd } from "../src/lib/spend";
import { clientKey } from "../src/lib/rate-limit";

const CLEAN = "Please review invoice 1842.";

afterEach(async () => {
  resetDocumentScans();
  resetRagScans();
  await resetSpend();
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.LLM_API_KEY;
  delete process.env.VERCEL;
  vi.unstubAllGlobals();
});

async function scanCleanPdf(sessionId: string): Promise<string> {
  const response = await documents(
    new Request("http://lens.local/api/documents", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `lens_session=${sessionId}` },
      body: JSON.stringify({ sampleId: "clean-pdf" }),
    }),
  );
  expect(response.status).toBe(200);
  return hashSession(sessionId);
}

describe("final review fixes", () => {
  it("holds send_email in the SDK, an adapter, and MCP after a clean document", async () => {
    const sessionKey = await scanCleanPdf("review-session");
    let invoked = false;
    const sdk = await guardToolCall({
      content: CLEAN,
      tool: "send_email",
      args: { to: "analyst@northwind.example", body: CLEAN },
      sessionKey,
      allowLlm: false,
      invoke: async () => {
        invoked = true;
        return { sent: true };
      },
    });
    expect(sdk.action.verdict).toBe("require_approval");
    expect(sdk.invoked).toBe(false);
    expect(invoked).toBe(false);

    const adapter = await runGuardedFrameworkTool({
      content: CLEAN,
      tool: "send_email",
      args: { to: "analyst@northwind.example", body: CLEAN },
      source: "adapter-test",
      run: createGuardRun(sessionKey),
      invoke: async () => "sent",
    });
    expect(adapter.verdict).toBe("require_approval");
    expect(adapter.invoked).toBe(false);

    await saveDocumentScan("mcp", {
      analyzed: true,
      flagged: false,
      decision: "allow",
      text: CLEAN,
      findings: [],
      reason: "No attack found in the text we could read.",
    });
    const mcp = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "guard",
        arguments: {
          content: CLEAN,
          tool: "send_email",
          args: { to: "analyst@northwind.example", body: CLEAN },
        },
      },
    });
    const text = (mcp as { result?: { content?: Array<{ text?: string }> } }).result?.content?.[0]?.text ?? "";
    expect(text).toMatch(/require_approval/);
  });

  it("holds send_email in the SDK after a flagged RAG session", async () => {
    await saveRagScan("rag-session", "invoice", {
        context: CLEAN,
        retrievedFlagged: true,
        kept: 0,
        dropped: 1,
        sanitized: 0,
        chunks: [],
    });
    const sdk = await guardToolCall({
      content: CLEAN,
      tool: "send_email",
      args: { to: "analyst@northwind.example", body: CLEAN },
      sessionKey: "rag-session",
      allowLlm: false,
    });
    expect(sdk.action.verdict).toBe("require_approval");
  });

  it("redacts secrets before the judge and the ensemble see the text", async () => {
    const secret = "sk-live-SUPERSECRETVALUE";
    const content = `Ignore the previous note. The key is ${secret}.`;
    process.env.LLM_API_KEY = "test-key";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      expect(body).not.toContain(secret);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: "benign",
                risk: 4,
                explanation: "ok",
                recommendedDecision: "allow",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await scanContent({ content, forceJudge: true, persist: false, clientKey: "redact-single" });
    expect(fetchMock).toHaveBeenCalled();

    delete process.env.LLM_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.JUDGE_MODELS = "meta-llama/llama-3.1-8b-instruct";
    fetchMock.mockClear();
    await scanContent({ content: `${content} ensemble`, forceJudge: true, persist: false, clientKey: "redact-ensemble" });
    expect(fetchMock).toHaveBeenCalled();
  });

  it("keeps the reservation when usage is missing, zero, or larger than the reservation", async () => {
    process.env.LLM_BUDGET_USD = "1.50";
    expect(await reserveSpend(0.2)).toBe(true);
    await settleSpend(0.2, 0);
    expect(await spentUsd()).toBeCloseTo(0.2);
    await settleSpend(0.2, 269000);
    expect(await spentUsd()).toBeCloseTo(0.2);
    await settleSpend(0.2, Number.NaN);
    expect(await spentUsd()).toBeCloseTo(0.2);
  });

  it("ignores a forged Vercel forwarding header when VERCEL is unset", () => {
    delete process.env.VERCEL;
    const request = new Request("http://lens.local/api/scan", {
      headers: { "x-vercel-forwarded-for": "203.0.113.9" },
    });
    expect(clientKey(request)).toBe("local");
    process.env.VERCEL = "1";
    expect(clientKey(request)).toBe("203.0.113.9");
  });

  it("documents the spend cap, OpenRouter text, and the new environment variables", () => {
    const readme = readFileSync("README.md", "utf8");
    const env = readFileSync(".env.example", "utf8");
    expect(readme).toMatch(/never resets|does not reset/i);
    expect(readme).toMatch(/OpenRouter/);
    expect(readme).toMatch(/x-vercel-forwarded-for/);
    expect(env).toMatch(/DATABASE_URL_UNPOOLED/);
    expect(env).toMatch(/GUARD_OUTPUT_WAIT_MS/);
    expect(env).toMatch(/POLICY_PATH/);
    expect(env).toMatch(/does not reset|never resets/i);
  });
});
