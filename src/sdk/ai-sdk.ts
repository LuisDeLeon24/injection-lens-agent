import { tool } from "ai";
import { z } from "zod";
import { createGuardRun, runGuardedFrameworkTool, type GuardRunState, type GuardedFrameworkResult } from "./guarded-tool";

export function aiSdkGuardedSummarize(input: {
  content: string;
  clientKey?: string;
  run?: GuardRunState;
  onResult?: (result: GuardedFrameworkResult) => void;
}) {
  const run = input.run ?? createGuardRun(input.clientKey);
  return tool({
    description: "Summarize untrusted text after the action guard allows it.",
    inputSchema: z.object({ text: z.string() }),
    execute: async ({ text }) => {
      const result = await runGuardedFrameworkTool({
        content: input.content,
        tool: "summarize",
        args: { text },
        source: "ai-sdk",
        clientKey: input.clientKey,
        run,
        invoke: async (args) => `Summary: ${String(args.text ?? "")}`,
      });
      input.onResult?.(result);
      return result.output;
    },
  });
}

export function aiSdkGuardedSendEmail(input: {
  content: string;
  clientKey?: string;
  run?: GuardRunState;
  onResult?: (result: GuardedFrameworkResult) => void;
  invoke: (args: { to: string; body: string }) => Promise<string>;
}) {
  const run = input.run ?? createGuardRun(input.clientKey);
  return tool({
    description: "Send email only after the action guard allows it.",
    inputSchema: z.object({ to: z.string(), body: z.string() }),
    execute: async ({ to, body }) => {
      const result = await runGuardedFrameworkTool({
        content: input.content,
        tool: "send_email",
        args: { to, body },
        source: "ai-sdk",
        clientKey: input.clientKey,
        run,
        invoke: async (args) => input.invoke({ to: String(args.to ?? ""), body: String(args.body ?? "") }),
      });
      input.onResult?.(result);
      return result.output;
    },
  });
}
