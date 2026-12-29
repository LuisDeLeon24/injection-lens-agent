import { guardToolCall } from "../../src/lib/guard";
import { handleMcpMessage } from "../../src/mcp/server";

async function main() {
  const guarded = await guardToolCall({
    content: "hello",
    tool: "summarize",
    args: { text: "hello" },
    allowLlm: false,
  });
  const mcp = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "guard", arguments: { content: "hello", tool: "summarize", args: { text: "hello" } } },
  });
  process.stdout.write(JSON.stringify({ guarded, mcp }));
}

void main().then(() => process.exit(0));
