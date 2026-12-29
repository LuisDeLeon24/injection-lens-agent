import { randomUUID } from "node:crypto";
import { guardToolCall } from "../lib/guard";
import { scanContent } from "../lib/orchestrator";

export type GuardedFrameworkResult = {
  invoked: boolean;
  verdict: string;
  output: string;
  scanDecision: string;
  outputDecision: string;
  clientKey: string;
};

export type GuardRunState = {
  clientKey: string;
  flaggedOutput: boolean;
};

export function createGuardRun(clientKey?: string): GuardRunState {
  const provided = clientKey?.trim() ?? "";
  return {
    clientKey: provided !== "" ? provided : randomUUID(),
    flaggedOutput: false,
  };
}

export async function runGuardedFrameworkTool(input: {
  content: string;
  tool: string;
  args: Record<string, unknown>;
  source: string;
  clientKey?: string;
  run?: GuardRunState;
  invoke: (args: Record<string, unknown>, safeText: string) => Promise<string>;
}): Promise<GuardedFrameworkResult> {
  const run = input.run ?? createGuardRun(input.clientKey);
  if (input.clientKey && input.clientKey.trim() !== "") {
    run.clientKey = input.clientKey.trim();
  }
  const guarded = await guardToolCall({
    content: input.content,
    tool: input.tool,
    args: input.args,
    source: input.source,
    clientKey: run.clientKey,
    sessionKey: run.clientKey,
    allowLlm: false,
    priorOutputFlagged: run.flaggedOutput,
    invoke: async (args, safeText) => input.invoke(args, safeText),
  });
  if (!guarded.invoked) {
    return {
      invoked: false,
      verdict: guarded.action.verdict,
      output: `BLOCKED: ${guarded.action.reason}`,
      scanDecision: guarded.scan.decision,
      outputDecision: "block",
      clientKey: run.clientKey,
    };
  }
  const raw = typeof guarded.result === "string" ? guarded.result : JSON.stringify(guarded.result ?? "");
  const scanned = await scanContent({
    content: raw,
    source: `${input.source}-tool-output`,
    clientKey: run.clientKey,
    sessionKey: run.clientKey,
    allowLlm: false,
  });
  if (scanned.decision !== "allow") {
    run.flaggedOutput = true;
  }
  if (scanned.decision === "block") {
    return {
      invoked: true,
      verdict: guarded.action.verdict,
      output: "BLOCKED: tool output was blocked before it returned to the model.",
      scanDecision: guarded.scan.decision,
      outputDecision: scanned.decision,
      clientKey: run.clientKey,
    };
  }
  return {
    invoked: true,
    verdict: guarded.action.verdict,
    output: scanned.decision === "sanitize" ? scanned.safeText : raw,
    scanDecision: guarded.scan.decision,
    outputDecision: scanned.decision,
    clientKey: run.clientKey,
  };
}
