import { readLlmConfig } from "@/lib/llm";
import { spendSnapshot } from "@/lib/spend";

export async function GET(): Promise<Response> {
  const llm = readLlmConfig();
  return Response.json({
    ok: true,
    service: "injection-lens-agent",
    llmConfigured: llm !== null,
    model: llm?.model ?? null,
    baseUrl: llm?.baseUrl ?? null,
    spend: spendSnapshot(),
  });
}
