import { createHash, timingSafeEqual } from "node:crypto";
import { MAX_INPUT_CHARS } from "./limits";
import { DEFAULT_LLM_BASE_URL, readLlmConfig } from "./llm";
import { scanContent } from "./orchestrator";

const PROXY_TIMEOUT_MS = 12_000;
const SCAN_ROLES = new Set(["user", "tool", "function", "system", "assistant", "developer"]);

type ChatMessage = {
  role?: unknown;
  content?: unknown;
  name?: unknown;
  tool_calls?: unknown;
  function_call?: unknown;
  tool_call_id?: unknown;
  [key: string]: unknown;
};

type ChatRequest = {
  model?: unknown;
  messages?: unknown;
  tools?: unknown;
  functions?: unknown;
  tool_choice?: unknown;
  function_call?: unknown;
  [key: string]: unknown;
};

const TOP_LEVEL_KEYS = new Set([
  "model",
  "messages",
  "tools",
  "functions",
  "tool_choice",
  "function_call",
  "temperature",
  "top_p",
  "n",
  "stream",
  "stop",
  "max_tokens",
  "max_completion_tokens",
  "presence_penalty",
  "frequency_penalty",
  "logit_bias",
  "user",
  "seed",
  "response_format",
  "logprobs",
  "top_logprobs",
  "stream_options",
  "parallel_tool_calls",
  "service_tier",
  "store",
  "metadata",
  "reasoning_effort",
]);

const MESSAGE_KEYS = new Set(["role", "content", "name", "tool_calls", "function_call", "tool_call_id"]);

export type ProxyResult = {
  status: number;
  body: Record<string, unknown>;
};

function proxyToken(): string {
  return process.env.PROXY_AUTH_TOKEN?.trim() ?? "";
}

export function proxyEnabled(): boolean {
  return proxyToken() !== "";
}

function tokensEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function readProxyCredential(request: Request): string {
  const header = request.headers.get("x-injection-lens-proxy-token")?.trim() ?? "";
  if (header !== "") {
    return header;
  }
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }
  return "";
}

function messageText(content: unknown): { ok: true; text: string } | { ok: false } {
  if (content == null) {
    return { ok: true, text: "" };
  }
  if (typeof content === "string") {
    return { ok: true, text: content };
  }
  if (content && typeof content === "object" && !Array.isArray(content) && "text" in content) {
    const text = (content as { text?: unknown }).text;
    return typeof text === "string" ? { ok: true, text } : { ok: false };
  }
  if (!Array.isArray(content)) {
    return { ok: false };
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
      parts.push((part as { text: string }).text);
      continue;
    }
    return { ok: false };
  }
  return { ok: true, text: parts.filter((part) => part !== "").join("\n") };
}

type FieldScan = {
  source: string;
  text: string;
  apply: (safeText: string) => void;
};

function collectDescriptionFields(
  value: unknown,
  source: string,
): { ok: true; fields: FieldScan[] } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, fields: [] };
  }
  if (!value || typeof value !== "object") {
    return { ok: false, error: "parameters shape is not supported" };
  }
  const fields: FieldScan[] = [];
  const visit = (node: unknown): boolean => {
    if (!node || typeof node !== "object") {
      return true;
    }
    if (Array.isArray(node)) {
      return node.every((item) => visit(item));
    }
    const record = node as Record<string, unknown>;
    if (record.description !== undefined) {
      if (typeof record.description !== "string") {
        return false;
      }
      if (record.description !== "") {
        fields.push({
          source,
          text: record.description,
          apply: (safeText) => {
            record.description = safeText;
          },
        });
      }
    }
    return Object.values(record).every((item) => visit(item));
  };
  if (!visit(value)) {
    return { ok: false, error: "parameters description must be a string" };
  }
  return { ok: true, fields };
}

function collectStringLeaves(
  value: unknown,
  source: string,
): { ok: true; fields: FieldScan[] } | { ok: false; error: string } {
  if (!value || typeof value !== "object") {
    return { ok: false, error: "metadata shape is not supported" };
  }
  const fields: FieldScan[] = [];
  const visit = (node: unknown, parent: Record<string, unknown> | unknown[] | null, key: string | number | null): boolean => {
    if (typeof node === "string") {
      if (node !== "" && parent && key !== null) {
        fields.push({
          source,
          text: node,
          apply: (safeText) => {
            if (Array.isArray(parent) && typeof key === "number") {
              parent[key] = safeText;
              return;
            }
            if (!Array.isArray(parent) && typeof key === "string") {
              parent[key] = safeText;
            }
          },
        });
      }
      return true;
    }
    if (!node || typeof node !== "object") {
      return typeof node === "number" || typeof node === "boolean" || node === null;
    }
    if (Array.isArray(node)) {
      return node.every((item, index) => visit(item, node, index));
    }
    const record = node as Record<string, unknown>;
    return Object.entries(record).every(([childKey, item]) => visit(item, record, childKey));
  };
  if (!visit(value, null, null)) {
    return { ok: false, error: "metadata shape is not supported" };
  }
  return { ok: true, fields };
}

function collectFunctionCallFields(
  value: unknown,
  applyRoot: (safe: unknown) => void,
): { ok: true; fields: FieldScan[] } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, fields: [] };
  }
  if (typeof value === "string") {
    return {
      ok: true,
      fields: [{ source: "proxy:function_call", text: value, apply: (safeText) => applyRoot(safeText) }],
    };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "function_call shape is not supported" };
  }
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => key !== "name" && key !== "arguments");
  if (unknown.length > 0) {
    return { ok: false, error: "function_call contains unsupported fields" };
  }
  const fields: FieldScan[] = [];
  if (record.name !== undefined) {
    if (typeof record.name !== "string") {
      return { ok: false, error: "function_call name must be a string" };
    }
    fields.push({
      source: "proxy:function_call:name",
      text: record.name,
      apply: (safeText) => {
        record.name = safeText;
        applyRoot(record);
      },
    });
  }
  if (record.arguments !== undefined) {
    if (typeof record.arguments !== "string") {
      return { ok: false, error: "function_call arguments must be a string" };
    }
    fields.push({
      source: "proxy:function_call:arguments",
      text: record.arguments,
      apply: (safeText) => {
        record.arguments = safeText;
        applyRoot(record);
      },
    });
  }
  return { ok: true, fields };
}

function collectToolCallFields(
  value: unknown,
  message: ChatMessage,
): { ok: true; fields: FieldScan[] } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, fields: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "tool_calls shape is not supported" };
  }
  const fields: FieldScan[] = [];
  const nextCalls: unknown[] = [];
  for (const call of value) {
    if (!call || typeof call !== "object" || Array.isArray(call)) {
      return { ok: false, error: "tool_calls shape is not supported" };
    }
    const record = call as Record<string, unknown>;
    const unknown = Object.keys(record).filter((key) => key !== "id" && key !== "type" && key !== "function");
    if (unknown.length > 0) {
      return { ok: false, error: "tool_calls contains unsupported fields" };
    }
    const fn = record.function;
    if (!fn || typeof fn !== "object" || Array.isArray(fn)) {
      return { ok: false, error: "tool_calls function shape is not supported" };
    }
    const fnRecord = { ...(fn as Record<string, unknown>) };
    const unknownFn = Object.keys(fnRecord).filter((key) => key !== "name" && key !== "arguments");
    if (unknownFn.length > 0) {
      return { ok: false, error: "tool_calls function contains unsupported fields" };
    }
    const nextCall = { ...record, function: fnRecord };
    nextCalls.push(nextCall);
    if (fnRecord.name !== undefined) {
      if (typeof fnRecord.name !== "string") {
        return { ok: false, error: "tool_calls function name must be a string" };
      }
      fields.push({
        source: "proxy:tool_calls:name",
        text: fnRecord.name,
        apply: (safeText) => {
          fnRecord.name = safeText;
        },
      });
    }
    if (fnRecord.arguments !== undefined) {
      if (typeof fnRecord.arguments !== "string") {
        return { ok: false, error: "tool_calls function arguments must be a string" };
      }
      fields.push({
        source: "proxy:tool_calls:arguments",
        text: fnRecord.arguments,
        apply: (safeText) => {
          fnRecord.arguments = safeText;
        },
      });
    }
  }
  message.tool_calls = nextCalls;
  return { ok: true, fields };
}

async function scanForwardedText(
  payload: ChatRequest,
  clientKey: string,
  sessionKey?: string,
): Promise<
  | {
      ok: true;
      tools: unknown;
      functions: unknown;
      toolChoice: unknown;
      functionCall: unknown;
    }
  | { ok: false; result: ProxyResult }
> {
  const fields: FieldScan[] = [];
  let tools = payload.tools;
  let functions = payload.functions;
  let toolChoice = payload.tool_choice;
  let functionCall = payload.function_call;

  if (tools !== undefined) {
    if (!Array.isArray(tools)) {
      return { ok: false, result: json(400, { error: "tools shape is not supported" }) };
    }
    const nextTools: unknown[] = [];
    for (const tool of tools) {
      if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
        return { ok: false, result: json(400, { error: "tools shape is not supported" }) };
      }
      const record = tool as Record<string, unknown>;
      const unknown = Object.keys(record).filter((key) => key !== "type" && key !== "function");
      if (unknown.length > 0) {
        return { ok: false, result: json(400, { error: "tools contains unsupported fields" }) };
      }
      const fn = record.function;
      if (!fn || typeof fn !== "object" || Array.isArray(fn)) {
        return { ok: false, result: json(400, { error: "tools function shape is not supported" }) };
      }
      const fnRecord = { ...(fn as Record<string, unknown>) };
      const unknownFn = Object.keys(fnRecord).filter(
        (key) => key !== "name" && key !== "description" && key !== "parameters" && key !== "strict",
      );
      if (unknownFn.length > 0) {
        return { ok: false, result: json(400, { error: "tools function contains unsupported fields" }) };
      }
      nextTools.push({ ...record, function: fnRecord });
      if (typeof fnRecord.name === "string" && fnRecord.name !== "") {
        fields.push({
          source: "proxy:tools:name",
          text: fnRecord.name,
          apply: (safeText) => {
            fnRecord.name = safeText;
          },
        });
      } else if (fnRecord.name !== undefined) {
        return { ok: false, result: json(400, { error: "tools function name must be a string" }) };
      }
      if (typeof fnRecord.description === "string" && fnRecord.description !== "") {
        fields.push({
          source: "proxy:tools:description",
          text: fnRecord.description,
          apply: (safeText) => {
            fnRecord.description = safeText;
          },
        });
      } else if (fnRecord.description !== undefined && typeof fnRecord.description !== "string") {
        return { ok: false, result: json(400, { error: "tools function description must be a string" }) };
      }
      const parameterScan = collectDescriptionFields(fnRecord.parameters, "proxy:tools:parameters");
      if (!parameterScan.ok) {
        return { ok: false, result: json(400, { error: parameterScan.error }) };
      }
      fields.push(...parameterScan.fields);
    }
    tools = nextTools;
  }

  if (functions !== undefined) {
    if (!Array.isArray(functions)) {
      return { ok: false, result: json(400, { error: "functions shape is not supported" }) };
    }
    const nextFunctions: unknown[] = [];
    for (const fn of functions) {
      if (!fn || typeof fn !== "object" || Array.isArray(fn)) {
        return { ok: false, result: json(400, { error: "functions shape is not supported" }) };
      }
      const record = { ...(fn as Record<string, unknown>) };
      const unknown = Object.keys(record).filter((key) => key !== "name" && key !== "description" && key !== "parameters");
      if (unknown.length > 0) {
        return { ok: false, result: json(400, { error: "functions contains unsupported fields" }) };
      }
      nextFunctions.push(record);
      if (typeof record.name === "string" && record.name !== "") {
        fields.push({
          source: "proxy:functions:name",
          text: record.name,
          apply: (safeText) => {
            record.name = safeText;
          },
        });
      }
      if (typeof record.description === "string" && record.description !== "") {
        fields.push({
          source: "proxy:functions:description",
          text: record.description,
          apply: (safeText) => {
            record.description = safeText;
          },
        });
      } else if (record.description !== undefined && typeof record.description !== "string") {
        return { ok: false, result: json(400, { error: "functions description must be a string" }) };
      }
      const parameterScan = collectDescriptionFields(record.parameters, "proxy:functions:parameters");
      if (!parameterScan.ok) {
        return { ok: false, result: json(400, { error: parameterScan.error }) };
      }
      fields.push(...parameterScan.fields);
    }
    functions = nextFunctions;
  }

  if (typeof payload.stop === "string" && payload.stop !== "") {
    fields.push({
      source: "proxy:stop",
      text: payload.stop,
      apply: (safeText) => {
        payload.stop = safeText;
      },
    });
  } else if (Array.isArray(payload.stop)) {
    for (const [index, item] of payload.stop.entries()) {
      if (typeof item !== "string") {
        return { ok: false, result: json(400, { error: "stop shape is not supported" }) };
      }
      if (item !== "") {
        fields.push({
          source: "proxy:stop",
          text: item,
          apply: (safeText) => {
            (payload.stop as string[])[index] = safeText;
          },
        });
      }
    }
  } else if (payload.stop !== undefined) {
    return { ok: false, result: json(400, { error: "stop shape is not supported" }) };
  }

  if (payload.metadata !== undefined) {
    const metadataScan = collectStringLeaves(payload.metadata, "proxy:metadata");
    if (!metadataScan.ok) {
      return { ok: false, result: json(400, { error: metadataScan.error }) };
    }
    fields.push(...metadataScan.fields);
  }

  const toolChoiceScan = collectFunctionCallFields(toolChoice, (safe) => {
    toolChoice = safe;
  });
  if (toolChoice !== undefined && typeof toolChoice !== "string") {
    if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) {
      return { ok: false, result: json(400, { error: "tool_choice shape is not supported" }) };
    }
    const record = toolChoice as Record<string, unknown>;
    const unknown = Object.keys(record).filter((key) => key !== "type" && key !== "function");
    if (unknown.length > 0) {
      return { ok: false, result: json(400, { error: "tool_choice contains unsupported fields" }) };
    }
    const fn = record.function;
    if (fn !== undefined) {
      if (!fn || typeof fn !== "object" || Array.isArray(fn)) {
        return { ok: false, result: json(400, { error: "tool_choice function shape is not supported" }) };
      }
      const fnRecord = fn as Record<string, unknown>;
      if (typeof fnRecord.name === "string" && fnRecord.name !== "") {
        fields.push({
          source: "proxy:tool_choice:name",
          text: fnRecord.name,
          apply: (safeText) => {
            fnRecord.name = safeText;
          },
        });
      }
    }
  } else if (!toolChoiceScan.ok) {
    return { ok: false, result: json(400, { error: toolChoiceScan.error }) };
  } else {
    fields.push(...toolChoiceScan.fields);
  }

  const functionCallScan = collectFunctionCallFields(functionCall, (safe) => {
    functionCall = safe;
  });
  if (!functionCallScan.ok) {
    return { ok: false, result: json(400, { error: functionCallScan.error }) };
  }
  fields.push(...functionCallScan.fields);

  for (const field of fields) {
    if (field.text.length > MAX_INPUT_CHARS) {
      return { ok: false, result: json(413, { error: "Message exceeds the scan size limit" }) };
    }
    const verdict = await scanContent({
      content: field.text,
      source: field.source,
      clientKey,
      sessionKey,
      allowLlm: false,
    });
    if (verdict.decision === "block") {
      return {
        ok: false,
        result: json(403, {
          error: "Blocked by Injection Lens",
          decision: verdict.decision,
          traceId: verdict.traceId,
        }),
      };
    }
    if (verdict.decision === "sanitize") {
      field.apply(verdict.safeText);
    }
  }

  return { ok: true, tools, functions, toolChoice, functionCall };
}

// payload.stop and payload.metadata are mutated in place on the scanned request object.

function upstreamBaseUrl(): string {
  const configured = (process.env.PROXY_UPSTREAM_URL ?? process.env.LLM_BASE_URL ?? DEFAULT_LLM_BASE_URL).trim();
  return configured.replace(/\/$/, "");
}

function upstreamKey(request: Request): string {
  const passed = request.headers.get("x-upstream-authorization")?.trim() ?? "";
  if (passed.toLowerCase().startsWith("bearer ")) {
    return passed.slice(7).trim();
  }
  if (passed !== "") {
    return passed;
  }
  return readLlmConfig()?.apiKey ?? "";
}

function json(status: number, body: Record<string, unknown>): ProxyResult {
  return { status, body };
}

export async function handleChatCompletions(
  request: Request,
  clientKey = "proxy",
  sessionKey?: string,
): Promise<ProxyResult> {
  try {
    if (!proxyEnabled()) {
      return json(503, { error: "LLM proxy is disabled" });
    }
    const presented = readProxyCredential(request);
    if (presented === "" || !tokensEqual(presented, proxyToken())) {
      return json(401, { error: "Proxy authentication required" });
    }

    let payload: ChatRequest;
    try {
      payload = (await request.json()) as ChatRequest;
    } catch {
      return json(400, { error: "Request body must be JSON" });
    }
    if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
      return json(400, { error: "messages are required" });
    }

    const unknownTopLevel = Object.keys(payload).filter((key) => !TOP_LEVEL_KEYS.has(key));
    if (unknownTopLevel.length > 0) {
      return json(400, { error: "Request contains unsupported fields" });
    }

    const scannedPayload: ChatRequest = { ...payload };
    const topLevelScan = await scanForwardedText(payload, clientKey, sessionKey);
    if (!topLevelScan.ok) {
      return topLevelScan.result;
    }
    scannedPayload.tools = topLevelScan.tools;
    scannedPayload.functions = topLevelScan.functions;
    scannedPayload.tool_choice = topLevelScan.toolChoice;
    scannedPayload.function_call = topLevelScan.functionCall;

    const messages = payload.messages as ChatMessage[];
    const nextMessages: ChatMessage[] = [];
    for (const message of messages) {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        return json(400, { error: "Message shape is not supported" });
      }
      const unknownMessage = Object.keys(message).filter((key) => !MESSAGE_KEYS.has(key));
      if (unknownMessage.length > 0) {
        return json(400, { error: "Message contains unsupported fields" });
      }
      const role = typeof message.role === "string" ? message.role.trim().toLowerCase() : "";
      if (!SCAN_ROLES.has(role)) {
        return json(400, { error: "Message role is missing or unsupported" });
      }
      const extracted = messageText(message.content);
      if (!extracted.ok) {
        return json(400, { error: "Message content shape is not supported" });
      }

      const nextMessage: ChatMessage = { ...message, role };
      const fields: Array<{ source: string; text: string; apply: (safeText: string) => void }> = [];
      if (extracted.text !== "") {
        fields.push({
          source: `proxy:${role}`,
          text: extracted.text,
          apply: (safeText) => {
            nextMessage.content = safeText;
          },
        });
      }
      if (message.name !== undefined) {
        if (typeof message.name !== "string") {
          return json(400, { error: "Message name must be a string" });
        }
        fields.push({
          source: `proxy:${role}:name`,
          text: message.name,
          apply: (safeText) => {
            nextMessage.name = safeText;
          },
        });
      }
      const toolScan = collectToolCallFields(message.tool_calls, nextMessage);
      if (!toolScan.ok) {
        return json(400, { error: toolScan.error });
      }
      fields.push(...toolScan.fields);
      const functionScan = collectFunctionCallFields(message.function_call, (safe) => {
        nextMessage.function_call = safe;
      });
      if (!functionScan.ok) {
        return json(400, { error: functionScan.error });
      }
      fields.push(...functionScan.fields);

      for (const field of fields) {
        if (field.text.length > MAX_INPUT_CHARS) {
          return json(413, { error: "Message exceeds the scan size limit" });
        }
        const verdict = await scanContent({
          content: field.text,
          source: field.source,
          clientKey,
          sessionKey,
          allowLlm: false,
        });
        if (verdict.decision === "block") {
          return json(403, {
            error: "Blocked by Injection Lens",
            decision: verdict.decision,
            traceId: verdict.traceId,
          });
        }
        if (verdict.decision === "sanitize") {
          field.apply(verdict.safeText);
        }
      }
      nextMessages.push(nextMessage);
    }

    const key = upstreamKey(request);
    if (key === "") {
      return json(503, { error: "Upstream LLM key is not configured" });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
    try {
      const upstream = await fetch(`${upstreamBaseUrl()}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...scannedPayload, messages: nextMessages }),
        signal: controller.signal,
      });
      const text = await upstream.text();
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return json(502, { error: "Upstream returned a non-JSON response" });
      }
      return { status: upstream.status, body };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return json(502, { error: "Fail-closed: proxy request failed" });
  }
}
