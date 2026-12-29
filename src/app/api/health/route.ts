import { readLlmConfig } from "@/lib/llm";
import { persistenceMode } from "@/lib/persist";
import { proxyEnabled } from "@/lib/proxy";
import { spendSnapshot } from "@/lib/spend";

export async function GET(): Promise<Response> {
  const llm = readLlmConfig();
  return Response.json({
    ok: true,
    service: "injection-lens-agent",
    llmConfigured: llm !== null,
    judgeMode: llm !== null ? "llm" : "rules+classifier",
    judgeStatus: llm !== null ? "LLM judge configured" : "LLM judge unavailable - rules + local classifier",
    model: llm?.model ?? null,
    baseUrl: llm?.baseUrl ?? null,
    spend: spendSnapshot(),
    proxyEnabled: proxyEnabled(),
    persistence: persistenceMode(),
    receiptSigningConfigured: (process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") !== "",
    publicDemoReady:
      persistenceMode() !== "memory" &&
      ((process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") !== "" || (process.env.VERCEL?.trim() ?? "") === ""),
  });
}
