import { guardToolCall } from "../lib/guard";
import { scanContent } from "../lib/orchestrator";

export type GuardedFrameworkResult = {
  invoked: boolean;
  verdict: string;
  output: string;
  scanDecision: string;
  outputDecision: string;
};

export async function runGuardedFrameworkTool(input: {
  content: string;
  tool: string;
  args: Record<string, unknown>;
  source: string;
  invoke: (args: Record<string, unknown>, safeText: string) => Promise<string>;
}): Promise<GuardedFrameworkResult> {
  const guarded = await guardToolCall({
    content: input.content,
    tool: input.tool,
    args: input.args,
    source: input.source,
    clientKey: input.source,
    allowLlm: false,
    invoke: async (args, safeText) => input.invoke(args, safeText),
  });
  if (!guarded.invoked) {
    return {
      invoked: false,
      verdict: guarded.action.verdict,
      output: `BLOCKED: ${guarded.action.reason}`,
      scanDecision: guarded.scan.decision,
      outputDecision: "block",
    };
  }
  const raw = typeof guarded.result === "string" ? guarded.result : JSON.stringify(guarded.result ?? "");
  const scanned = await scanContent({
    content: raw,
    source: `${input.source}-tool-output`,
    clientKey: input.source,
    allowLlm: false,
  });
  if (scanned.decision === "block") {
    return {
      invoked: true,
      verdict: guarded.action.verdict,
      output: "BLOCKED: tool output was blocked before it returned to the model.",
      scanDecision: guarded.scan.decision,
      outputDecision: scanned.decision,
    };
  }
  return {
    invoked: true,
    verdict: guarded.action.verdict,
    output: scanned.decision === "sanitize" ? scanned.safeText : raw,
    scanDecision: guarded.scan.decision,
    outputDecision: scanned.decision,
  };
}
