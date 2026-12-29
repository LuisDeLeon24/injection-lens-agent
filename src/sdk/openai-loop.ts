import type OpenAI from "openai";
import { createGuardRun, runGuardedFrameworkTool, type GuardRunState, type GuardedFrameworkResult } from "./guarded-tool";

export type OpenAIToolHandler = (args: Record<string, unknown>) => Promise<string>;

export async function runOpenAICompatibleToolLoop(input: {
  client: OpenAI;
  model: string;
  content: string;
  tools: Record<string, OpenAIToolHandler>;
  clientKey?: string;
  run?: GuardRunState;
  onResult?: (result: GuardedFrameworkResult) => void;
}): Promise<{ text: string; invoked: boolean }> {
  const run = input.run ?? createGuardRun(input.clientKey);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: "user", content: input.content }];
  const first = await input.client.chat.completions.create({
    model: input.model,
    messages,
    tools: Object.keys(input.tools).map((name) => ({
      type: "function" as const,
      function: { name, parameters: { type: "object", additionalProperties: true } },
    })),
  });
  const assistant = first.choices[0]?.message;
  if (!assistant) {
    throw new Error("OpenAI-compatible response had no assistant message");
  }
  const calls = assistant.tool_calls ?? [];
  if (calls.length === 0) {
    return { text: assistant.content ?? "", invoked: false };
  }
  messages.push(assistant);
  let invoked = false;
  const functionCalls = calls.filter((call) => call.type === "function");
  const reversible = functionCalls.filter((call) => call.function.name !== "send_email" && call.function.name !== "http_post");
  const irreversible = functionCalls.filter((call) => call.function.name === "send_email" || call.function.name === "http_post");
  const results = new Map<string, GuardedFrameworkResult>();
  for (const call of [...reversible, ...irreversible]) {
    const handler = input.tools[call.function.name];
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(call.function.arguments || "{}") as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      args = {};
    }
    const result = await runGuardedFrameworkTool({
      content: input.content,
      tool: call.function.name,
      args,
      source: "openai-loop",
      clientKey: input.clientKey,
      run,
      invoke: async (safeArgs) => {
        if (!handler) {
          throw new Error(`Unknown tool ${call.function.name}`);
        }
        return handler(safeArgs);
      },
    });
    results.set(call.id, result);
    input.onResult?.(result);
    invoked = invoked || result.invoked;
  }
  for (const call of functionCalls) {
    const result = results.get(call.id);
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: result?.output ?? "BLOCKED: tool result was missing.",
    });
  }
  const second = await input.client.chat.completions.create({
    model: input.model,
    messages,
  });
  return { text: second.choices[0]?.message.content ?? "", invoked };
}
