import { AsyncLocalStorage } from "node:async_hooks";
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
  pendingOutputs: number;
  outputWaiters: Array<() => void>;
};

const IRREVERSIBLE_TOOLS = new Set(["send_email", "http_post"]);
const GUARD_OUTPUT_WAIT_MS = 2_000;
const GUARD_OUTPUT_WAIT_MAX_MS = 10_000;

export function guardOutputWaitMs(): number {
  const raw = Number(process.env.GUARD_OUTPUT_WAIT_MS ?? GUARD_OUTPUT_WAIT_MS);
  if (!Number.isFinite(raw) || raw <= 0) {
    return GUARD_OUTPUT_WAIT_MS;
  }
  return Math.min(GUARD_OUTPUT_WAIT_MAX_MS, Math.floor(raw));
}
const activeRun = new AsyncLocalStorage<GuardRunState>();

export function createGuardRun(clientKey?: string): GuardRunState {
  const provided = clientKey?.trim() ?? "";
  return {
    clientKey: provided !== "" ? provided : randomUUID(),
    flaggedOutput: false,
    pendingOutputs: 0,
    outputWaiters: [],
  };
}

function isIrreversibleTool(tool: string): boolean {
  return IRREVERSIBLE_TOOLS.has(tool);
}

function beginOutputScan(run: GuardRunState): void {
  run.pendingOutputs += 1;
}

function finishOutputScan(run: GuardRunState): void {
  run.pendingOutputs = Math.max(0, run.pendingOutputs - 1);
  if (run.pendingOutputs === 0) {
    const waiters = run.outputWaiters.splice(0);
    for (const waiter of waiters) {
      waiter();
    }
  }
}

async function waitForPendingOutputs(run: GuardRunState): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  const deadline = Date.now() + guardOutputWaitMs();
  while (run.pendingOutputs > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error("Timed out waiting for an earlier tool output. The request failed closed.");
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for an earlier tool output. The request failed closed."));
      }, remaining);
      run.outputWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

function deniedResult(run: GuardRunState, reason: string): GuardedFrameworkResult {
  return {
    invoked: false,
    verdict: "block",
    output: `BLOCKED: ${reason}`,
    scanDecision: "block",
    outputDecision: "block",
    clientKey: run.clientKey,
  };
}

function toolOutputText(result: unknown): string {
  if (typeof result === "string") {
    return result;
  }
  if (result instanceof ReadableStream || (typeof result === "object" && result !== null && Symbol.asyncIterator in result)) {
    throw new Error("Streamed tool outputs are unsupported.");
  }
  return JSON.stringify(result ?? "");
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
  if (activeRun.getStore() === run) {
    return deniedResult(run, "A nested guarded call on the same run was denied.");
  }
  return activeRun.run(run, async () => {
    const reversible = !isIrreversibleTool(input.tool);
    if (reversible) {
      beginOutputScan(run);
    } else {
      try {
        await waitForPendingOutputs(run);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "The request failed closed.";
        return deniedResult(run, reason);
      }
    }
    try {
      return await runGuardedFrameworkToolBody(input, run);
    } finally {
      if (reversible) {
        finishOutputScan(run);
      }
    }
  });
}

async function runGuardedFrameworkToolBody(
  input: {
    content: string;
    tool: string;
    args: Record<string, unknown>;
    source: string;
    clientKey?: string;
    run?: GuardRunState;
    invoke: (args: Record<string, unknown>, safeText: string) => Promise<string>;
  },
  run: GuardRunState,
): Promise<GuardedFrameworkResult> {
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
  const raw = toolOutputText(guarded.result);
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
