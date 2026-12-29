import { approvalMode, approvalModeWarning } from "@/lib/approval-mode";
import { approverEnabled } from "@/lib/approver";
import { readLlmConfig } from "@/lib/llm";
import { persistenceMode, probeStore } from "@/lib/persist";
import { loadPolicy } from "@/lib/policy";
import { proxyEnabled } from "@/lib/proxy";
import { receiptSigningMode } from "@/lib/receipts";
import { spendSnapshot } from "@/lib/spend";

export async function GET(): Promise<Response> {
  const llm = readLlmConfig();
  let signingMode: "configured" | "ephemeral-local" | "missing" = "missing";
  let signingLabel = "RECEIPT_SIGNING_KEY is required on Vercel";
  try {
    signingMode = receiptSigningMode();
    signingLabel =
      signingMode === "configured"
        ? "Receipts signed with RECEIPT_SIGNING_KEY"
        : "Receipts signed with an ephemeral local key";
  } catch {
    signingMode = "missing";
  }
  const store = await probeStore();
  return Response.json({
    ok: store !== "unavailable",
    store,
    service: "injection-lens-agent",
    llmConfigured: llm !== null,
    judgeMode: llm !== null ? "llm" : "rules+classifier",
    judgeStatus: llm !== null ? "LLM judge configured" : "LLM judge unavailable - rules + local classifier",
    model: llm?.model ?? null,
    baseUrl: llm?.baseUrl ?? null,
    spend: spendSnapshot(),
    proxyEnabled: proxyEnabled(),
    approverEnabled: approverEnabled(),
    approvalMode: approvalMode(),
    approvalModeWarning: approvalModeWarning(),
    persistence: persistenceMode(),
    policySource: loadPolicy().source,
    policyVersion: loadPolicy().version,
    receiptSigningConfigured: (process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") !== "",
    receiptSigningMode: signingMode,
    receiptSigningLabel: signingLabel,
    publicDemoReady:
      store === "ok" &&
      ((process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") !== "" || (process.env.VERCEL?.trim() ?? "") === ""),
  }, { status: store === "unavailable" ? 503 : 200 });
}
