import { readLlmConfig } from "@/lib/llm";
import { proxyEnabled } from "@/lib/proxy";
import { spendSnapshot } from "@/lib/spend";

export async function GET(): Promise<Response> {
  const llm = readLlmConfig();
  return Response.json({
    ok: true,
    service: "injection-lens-agent",
    llmConfigured: llm !== null,
    judgeMode: llm !== null ? "llm" : "rules-only",
    judgeStatus: llm !== null ? "LLM judge configured" : "LLM judge unavailable - rules-only mode",
    model: llm?.model ?? null,
    baseUrl: llm?.baseUrl ?? null,
    spend: spendSnapshot(),
    proxyEnabled: proxyEnabled(),
  });
}
