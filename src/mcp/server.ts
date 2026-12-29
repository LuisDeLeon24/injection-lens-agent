import { createInterface } from "node:readline";
import { hashCanonical, issueApproval, persistIssuedApproval } from "../lib/action-guard/approvals";
import { grantPendingApproval, guardToolCall, type GuardedToolResult } from "../lib/guard";
import { scanContent } from "../lib/orchestrator";

const PROTOCOL_VERSION = "2025-11-25";

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
};

const TOOLS = [
  {
    name: "scan",
    description: "Scan untrusted content and return allow, sanitize, or block.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        source: { type: "string" },
      },
      required: ["content"],
    },
  },
  {
    name: "guard",
    description: "Scan untrusted content, then evaluate a tool call against the action guard.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        tool: { type: "string" },
        args: { type: "object" },
        source: { type: "string" },
      },
      required: ["content", "tool"],
    },
  },
  {
    name: "approve",
    description: "Grant a pending action with APPROVER_TOKEN. Disabled when that token is unset.",
    inputSchema: {
      type: "object",
      properties: {
        pendingId: { type: "string" },
        approverToken: { type: "string" },
      },
      required: ["pendingId", "approverToken"],
    },
  },
] as const;

function writeMessage(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function textResult(value: unknown, isError = false): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    isError,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const SESSION_ARG_KEYS = ["session", "sessionId", "sessionKey", "session_id"];

function hasSessionArgument(args: Record<string, unknown>): boolean {
  if (SESSION_ARG_KEYS.some((key) => key in args)) {
    return true;
  }
  const nested = asRecord(args.args);
  return SESSION_ARG_KEYS.some((key) => key in nested);
}

async function requireMcpApproval(
  guarded: GuardedToolResult,
  tool: string,
  args: Record<string, unknown>,
  content: string,
): Promise<GuardedToolResult> {
  if (tool !== "send_email" && tool !== "http_post") {
    return guarded;
  }
  if (guarded.action.verdict === "block" || guarded.action.verdict === "require_approval") {
    return guarded;
  }
  const pendingId = issueApproval({
    sessionKey: "mcp",
    tool,
    argsHash: hashCanonical(args),
    contentHash: hashCanonical(content),
    traceId: guarded.scan.traceId,
  });
  await persistIssuedApproval(pendingId);
  return {
    ...guarded,
    invoked: false,
    action: {
      verdict: "require_approval",
      reason: "MCP cannot know what its client has read, so send_email and http_post need human approval.",
      pendingId,
      provenance: guarded.action.provenance,
    },
  };
}

async function callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    if (name === "scan") {
      const content = typeof args.content === "string" ? args.content : "";
      if (content === "") {
        return textResult({ decision: "block", error: "Fail-closed: content is required" }, true);
      }
      const verdict = await scanContent({
        content,
        source: typeof args.source === "string" ? args.source : "mcp",
        clientKey: "mcp",
        allowLlm: false,
      });
      return textResult({
        decision: verdict.decision,
        riskScore: verdict.riskScore,
        safeText: verdict.safeText,
        traceId: verdict.traceId,
        findings: verdict.findings,
      });
    }
    if (name === "guard") {
      if (hasSessionArgument(args)) {
        return textResult({ decision: "block", error: "Fail-closed: session id is not accepted" }, true);
      }
      const content = typeof args.content === "string" ? args.content : "";
      const tool = typeof args.tool === "string" ? args.tool : "";
      const toolArgs = asRecord(args.args);
      const pendingId = typeof args.pendingId === "string" ? args.pendingId : undefined;
      const guarded = await guardToolCall({
        content,
        tool,
        args: toolArgs,
        source: typeof args.source === "string" ? args.source : "mcp",
        clientKey: "mcp",
        pendingId,
        allowLlm: false,
      });
      const decided = pendingId ? guarded : await requireMcpApproval(guarded, tool, toolArgs, content);
      return textResult(decided, decided.action.verdict === "block");
    }
    if (name === "approve") {
      const pendingId = typeof args.pendingId === "string" ? args.pendingId : "";
      const approverToken = typeof args.approverToken === "string" ? args.approverToken : "";
      const granted = await grantPendingApproval({ pendingId, approverToken });
      return textResult(
        { granted: granted.granted, approvedBy: granted.approvedBy, reason: granted.reason },
        !granted.granted,
      );
    }
    return textResult({ error: `Unknown tool ${name}` }, true);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "unknown";
    console.error("mcp tool failed", code);
    return textResult({ decision: "block", error: "The request failed closed." }, true);
  }
}

export async function handleMcpMessage(message: JsonRpcRequest): Promise<Record<string, unknown> | null> {
  const method = typeof message.method === "string" ? message.method : "";
  const id = message.id;
  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }
  if (id === undefined) {
    return null;
  }
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "injection-lens-agent", version: "0.1.0" },
        instructions: "Use scan for untrusted content and guard before any tool call.",
      },
    };
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (method === "tools/call") {
    const params = asRecord(message.params);
    const name = typeof params.name === "string" ? params.name : "";
    const args = asRecord(params.arguments);
    const result = await callTool(name, args);
    return { jsonrpc: "2.0", id, result };
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      const response = await handleMcpMessage(parsed);
      if (response) {
        writeMessage(response);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid request";
      writeMessage({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Fail-closed: ${message}` },
      });
    }
  }
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("src/mcp/server.ts") || entry.endsWith("src/mcp/server.js")) {
  void main();
}
