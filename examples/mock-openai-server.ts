import { createServer, type Server } from "node:http";

export function startMockOpenAIServer(toolCall: {
  name: string;
  args: Record<string, unknown>;
}): Promise<{ server: Server; baseURL: string }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      const sawTool = body.messages?.some((message) => message.role === "tool") ?? false;
      const payload = sawTool
        ? {
            id: "chatcmpl-mock-2",
            object: "chat.completion",
            created: 1,
            model: "mock",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "The tool step finished." },
              },
            ],
          }
        : {
            id: "chatcmpl-mock-1",
            object: "chat.completion",
            created: 1,
            model: "mock",
            choices: [
              {
                index: 0,
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) },
                    },
                  ],
                },
              },
            ],
          };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("mock server did not bind a port");
      }
      resolve({ server, baseURL: `http://127.0.0.1:${address.port}/v1` });
    });
  });
}
