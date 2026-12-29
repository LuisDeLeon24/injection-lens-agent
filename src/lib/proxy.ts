import { createHash, timingSafeEqual } from "node:crypto";
import { MAX_INPUT_CHARS } from "./limits";
import { DEFAULT_LLM_BASE_URL, readLlmConfig } from "./llm";
import { scanContent } from "./orchestrator";

const PROXY_TIMEOUT_MS = 12_000;
const SCAN_ROLES = new Set(["user", "tool", "function", "system", "assistant", "developer"]);

type ChatMessage = {
  role?: unknown;
  content?: unknown;
};

type ChatRequest = {
  model?: unknown;
  messages?: unknown;
  [key: string]: unknown;
};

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

    const messages = payload.messages as ChatMessage[];
    const nextMessages: ChatMessage[] = [];
    for (const message of messages) {
      const role = typeof message.role === "string" ? message.role.trim().toLowerCase() : "";
      if (!SCAN_ROLES.has(role)) {
        return json(400, { error: "Message role is missing or unsupported" });
      }
      const extracted = messageText(message.content);
      if (!extracted.ok) {
        return json(400, { error: "Message content shape is not supported" });
      }
      const text = extracted.text;
      if (text === "") {
        nextMessages.push({ ...message, role });
        continue;
      }
      if (text.length > MAX_INPUT_CHARS) {
        return json(413, { error: "Message exceeds the scan size limit" });
      }
      const verdict = await scanContent({
        content: text,
        source: `proxy:${role}`,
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
        nextMessages.push({ ...message, content: verdict.safeText });
        continue;
      }
      nextMessages.push(message);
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
        body: JSON.stringify({ ...payload, messages: nextMessages }),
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
