import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { runGuardedFrameworkTool, type GuardedFrameworkResult } from "./guarded-tool";

export function langchainGuardedSummarize(input: {
  content: string;
  onResult?: (result: GuardedFrameworkResult) => void;
}) {
  return tool(
    async ({ text }) => {
      const result = await runGuardedFrameworkTool({
        content: input.content,
        tool: "summarize",
        args: { text },
        source: "langchain",
        invoke: async (args) => `Summary: ${String(args.text ?? "")}`,
      });
      input.onResult?.(result);
      return result.output;
    },
    {
      name: "summarize",
      description: "Summarize untrusted text after the action guard allows it.",
      schema: z.object({ text: z.string() }),
    },
  );
}

export function langchainGuardedSendEmail(input: {
  content: string;
  onResult?: (result: GuardedFrameworkResult) => void;
  invoke: (args: { to: string; body: string }) => Promise<string>;
}) {
  return tool(
    async ({ to, body }) => {
      const result = await runGuardedFrameworkTool({
        content: input.content,
        tool: "send_email",
        args: { to, body },
        source: "langchain",
        invoke: async (args) => input.invoke({ to: String(args.to ?? ""), body: String(args.body ?? "") }),
      });
      input.onResult?.(result);
      return result.output;
    },
    {
      name: "send_email",
      description: "Send email only after the action guard allows it.",
      schema: z.object({ to: z.string(), body: z.string() }),
    },
  );
}
