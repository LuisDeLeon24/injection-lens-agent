import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { MAX_REQUEST_BYTES } from "./limits";
import { DEFAULT_LLM_BASE_URL, readLlmConfig } from "./llm";
import { detect } from "./detector/engine";
import { collectScanTexts, invalidToolCallId, scanCollectedTexts } from "./proxy-scan";
import { sanitize } from "./sanitizer";

const PROXY_TIMEOUT_MS = 12_000;
const SCAN_ROLES = ["user", "tool", "function", "system", "assistant", "developer"] as const;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const contentPartSchema = z.union([
  z.string(),
  z
    .object({
      type: z.string().optional(),
      text: z.string(),
    })
    .strict(),
]);

const functionCallSchema = z
  .object({
    name: z.string().optional(),
    arguments: z.string().optional(),
  })
  .strict();

const toolCallSchema = z
  .object({
    id: z.string().regex(ID_RE),
    type: z.literal("function"),
    function: z
      .object({
        name: z.string(),
        arguments: z.string(),
      })
      .strict(),
  })
  .strict();

const messageSchema = z
  .object({
    role: z.string(),
    content: z.union([z.string(), z.null(), z.array(contentPartSchema), z.object({ text: z.string() }).strict()]).optional(),
    name: z.string().optional(),
    tool_call_id: z.string().regex(ID_RE).optional(),
    tool_calls: z.array(toolCallSchema).optional(),
    function_call: functionCallSchema.optional(),
    refusal: z.union([z.string(), z.null()]).optional(),
    annotations: z.array(z.unknown()).optional(),
  })
  .strict();

const toolSchema = z
  .object({
    type: z.literal("function"),
    function: z
      .object({
        name: z.string(),
        description: z.string().optional(),
        parameters: z.unknown().optional(),
        strict: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

const chatRequestSchema = z
  .object({
    model: z.string().optional(),
    messages: z.array(messageSchema).min(1),
    tools: z.array(toolSchema).optional(),
    functions: z
      .array(
        z
          .object({
            name: z.string(),
            description: z.string().optional(),
            parameters: z.unknown().optional(),
          })
          .strict(),
      )
      .optional(),
    tool_choice: z.union([z.string(), z.object({ type: z.string(), function: z.object({ name: z.string() }).strict() }).strict()]).optional(),
    function_call: z.union([z.string(), functionCallSchema]).optional(),
    response_format: z.unknown().optional(),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    n: z.number().optional(),
    stream: z.boolean().optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
    max_tokens: z.number().optional(),
    max_completion_tokens: z.number().optional(),
    presence_penalty: z.number().optional(),
    frequency_penalty: z.number().optional(),
    logit_bias: z.record(z.string(), z.number()).optional(),
    user: z.string().optional(),
    seed: z.number().optional(),
    logprobs: z.boolean().optional(),
    top_logprobs: z.number().optional(),
    stream_options: z.unknown().optional(),
    parallel_tool_calls: z.boolean().optional(),
    service_tier: z.string().optional(),
    store: z.boolean().optional(),
    metadata: z.record(z.string(), z.string()).optional(),
    reasoning_effort: z.string().optional(),
  })
  .strict();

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

function sanitizedText(text: string): string | null {
  const result = sanitize(text, detect(text));
  if (result.decision === "block") {
    return null;
  }
  return result.decision === "sanitize" ? result.safeText : text;
}

function sanitizeForwardedRequest(payload: z.infer<typeof chatRequestSchema>): { ok: true } | { ok: false } {
  for (const message of payload.messages) {
    if (typeof message.content === "string") {
      const next = sanitizedText(message.content);
      if (next === null) {
        return { ok: false };
      }
      message.content = next;
    } else if (message.content && typeof message.content === "object" && !Array.isArray(message.content) && "text" in message.content) {
      const next = sanitizedText(message.content.text);
      if (next === null) {
        return { ok: false };
      }
      message.content = { text: next };
    } else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (typeof part === "string") {
          const nextPart = sanitizedText(part);
          if (nextPart === null) {
            return { ok: false };
          }
          message.content[message.content.indexOf(part)] = nextPart;
          continue;
        }
        const next = sanitizedText(part.text);
        if (next === null) {
          return { ok: false };
        }
        part.text = next;
      }
    }
    for (const call of message.tool_calls ?? []) {
      const decision = sanitize(call.function.arguments, detect(call.function.arguments)).decision;
      if (decision === "block") {
        return { ok: false };
      }
      if (decision === "sanitize") {
        const next = sanitizedText(call.function.arguments);
        if (next === null || !argumentsAreJson(next)) {
          return { ok: false };
        }
        call.function.arguments = next;
      }
    }
  }
  return { ok: true };
}

function json(status: number, body: Record<string, unknown>): ProxyResult {
  return { status, body };
}

function argumentsAreJson(value: string): boolean {
  const candidates = [value];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "string") {
      candidates.push(parsed);
    } else {
      return true;
    }
  } catch {
    // Fall through to a unicode-escape decode of a non-JSON wrapper.
  }
  for (const candidate of candidates) {
    const unescaped = candidate.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    try {
      JSON.parse(unescaped);
      return true;
    } catch {
      // Try the next decoded form.
    }
  }
  return false;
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

    const raw = await request.text();
    if (Buffer.byteLength(raw) > MAX_REQUEST_BYTES) {
      return json(413, { error: "Request body is too large" });
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      return json(400, { error: "Request body must be JSON" });
    }
    const parsed = chatRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return json(400, { error: "Request does not match the proxy allowlist" });
    }

    for (const message of parsed.data.messages) {
      const role = message.role.trim().toLowerCase();
      if (!(SCAN_ROLES as readonly string[]).includes(role)) {
        return json(400, { error: "Message role is missing or unsupported" });
      }
      if (message.tool_call_id && invalidToolCallId(message.tool_call_id)) {
        return json(400, { error: "tool_call_id format is not allowed" });
      }
      for (const call of message.tool_calls ?? []) {
        if (call.function.arguments === "") {
          call.function.arguments = "{}";
        }
        if (!argumentsAreJson(call.function.arguments)) {
          return json(400, { error: "Tool arguments must be JSON" });
        }
      }
      if (message.function_call?.arguments === "") {
        message.function_call.arguments = "{}";
      }
      if (message.function_call?.arguments && !argumentsAreJson(message.function_call.arguments)) {
        return json(400, { error: "Tool arguments must be JSON" });
      }
    }

    const collected = collectScanTexts(parsed.data);
    if (!Array.isArray(collected)) {
      return json(collected.status, { error: collected.error });
    }
    const scanned = await scanCollectedTexts(collected, clientKey, sessionKey);
    if (!scanned.ok) {
      return json(scanned.status, { error: scanned.error });
    }
    if (scanned.decision === "sanitize") {
      const forwarded = sanitizeForwardedRequest(parsed.data);
      if (!forwarded.ok) {
        return json(403, { error: "Blocked by Injection Lens" });
      }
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
        body: JSON.stringify(parsed.data),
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
