import { decodeBase64 } from "./detector/text";
import { detect } from "./detector/engine";
import { MAX_INPUT_CHARS } from "./limits";
import { scanContent } from "./orchestrator";
import { sanitize } from "./sanitizer";

const MAX_DECODE_DEPTH = 4;
const MAX_DECODE_CHARS = MAX_INPUT_CHARS;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type ScanFailure = { ok: false; status: number; error: string };
export type ScanSuccess = { ok: true };

function decodeUrlLayer(text: string): string {
  if (!/%[0-9a-fA-F]{2}/.test(text)) {
    return text;
  }
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

function decodeUnicodeEscapes(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("\"");
}

export function collectScanTexts(value: unknown, depth = 0, into: string[] = []): string[] | ScanFailure {
  if (depth > MAX_DECODE_DEPTH) {
    return { ok: false, status: 400, error: "Decoded input exceeds the depth limit" };
  }
  if (typeof value === "string") {
    if (value.length > MAX_DECODE_CHARS) {
      return { ok: false, status: 413, error: "Decoded input exceeds the scan size limit" };
    }
    if (value !== "") {
      into.push(value);
    }
    if (looksLikeJson(value)) {
      try {
        const parsed = JSON.parse(value) as unknown;
        const nested = collectScanTexts(parsed, depth + 1, into);
        if (!Array.isArray(nested)) {
          return nested;
        }
      } catch {
        // Plain text can start with [ or {. Scan it as text instead of rejecting it.
      }
    }
    const unescaped = decodeUnicodeEscapes(value);
    if (unescaped !== value) {
      const nested = collectScanTexts(unescaped, depth + 1, into);
      if (!Array.isArray(nested)) {
        return nested;
      }
    }
    const urlDecoded = decodeUrlLayer(value);
    if (urlDecoded !== value) {
      const nested = collectScanTexts(urlDecoded, depth + 1, into);
      if (!Array.isArray(nested)) {
        return nested;
      }
    }
    const base64Decoded = decodeBase64(value);
    if (base64Decoded && base64Decoded !== value) {
      const nested = collectScanTexts(base64Decoded, depth + 1, into);
      if (!Array.isArray(nested)) {
        return nested;
      }
    }
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = collectScanTexts(item, depth, into);
      if (!Array.isArray(nested)) {
        return nested;
      }
    }
    return into;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key !== "") {
        into.push(key);
      }
      const nested = collectScanTexts(child, depth, into);
      if (!Array.isArray(nested)) {
        return nested;
      }
    }
  }
  return into;
}

export function invalidToolCallId(value: unknown): boolean {
  return typeof value !== "string" || !ID_RE.test(value);
}

export async function scanCollectedTexts(
  texts: string[],
  clientKey: string,
  sessionKey?: string,
): Promise<ScanSuccess | ScanFailure> {
  const joined = texts.join(" ");
  if (joined.length > MAX_INPUT_CHARS) {
    return { ok: false, status: 413, error: "Joined request text exceeds the scan size limit" };
  }
  for (const text of texts) {
    const verdict = await scanContent({
      content: text,
      source: "proxy:walk",
      clientKey,
      sessionKey,
      allowLlm: false,
      persist: false,
    });
    if (verdict.decision !== "allow") {
      await persistProxyDecision("block", joined || text, clientKey, sessionKey);
      return { ok: false, status: 403, error: "Blocked by Injection Lens" };
    }
  }
  if (joined !== "") {
    const joinedDecision = sanitize(joined, detect(joined), undefined, { useClassifier: false }).decision;
    if (joinedDecision !== "allow") {
      await persistProxyDecision("block", joined, clientKey, sessionKey);
      return { ok: false, status: 403, error: "Blocked by Injection Lens" };
    }
  }
  await persistProxyDecision("allow", joined || "empty proxy request", clientKey, sessionKey);
  return { ok: true };
}

async function persistProxyDecision(
  decision: "allow" | "block",
  _content: string,
  clientKey: string,
  sessionKey?: string,
): Promise<void> {
  await scanContent({
    content: decision === "allow" ? "Proxy request allowed." : "Proxy request blocked.",
    source: "proxy:request",
    clientKey,
    sessionKey,
    allowLlm: false,
  });
}
