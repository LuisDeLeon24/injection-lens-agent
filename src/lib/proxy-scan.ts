import { randomUUID } from "node:crypto";
import { decodeBase64 } from "./detector/text";
import { detect } from "./detector/engine";
import { MAX_INPUT_CHARS } from "./limits";
import { scanContent } from "./orchestrator";
import { recordReceipt } from "./receipts";
import { sanitize } from "./sanitizer";
import { saveTrace } from "./store";
import type { Decision } from "./types";

const MAX_DECODE_DEPTH = 4;
const MAX_DECODE_CHARS = MAX_INPUT_CHARS;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type ScanFailure = { ok: false; status: number; error: string };
export type ScanSuccess = { ok: true; decision: Decision };

function decodeUrlLayer(text: string): string {
  if (!/%[0-9a-fA-F]{2}/.test(text)) {
    return text;
  }
  return text.replace(/\+/g, " ").replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function decodeColonHex(text: string): string {
  return text.replace(/\b(?:[0-9a-fA-F]{2}:){7,}[0-9a-fA-F]{2}\b/g, (chunk) => {
    const decoded = Buffer.from(chunk.split(":").join(""), "hex").toString("utf8");
    return decoded && !decoded.includes("\uFFFD") ? decoded : chunk;
  });
}

function decodeBase64Chunks(text: string): string[] {
  const decoded: string[] = [];
  const pattern = /[A-Za-z0-9+/]{24,}={0,2}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = decodeBase64(match[0]);
    if (value && value !== match[0]) {
      decoded.push(value);
    }
  }
  return decoded;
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
    const colonHex = decodeColonHex(value);
    if (colonHex !== value) {
      const nested = collectScanTexts(colonHex, depth + 1, into);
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
    for (const chunk of decodeBase64Chunks(value)) {
      const nested = collectScanTexts(chunk, depth + 1, into);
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
  let decision: Decision = "allow";
  for (const text of texts) {
    const verdict = await scanContent({
      content: text,
      source: "proxy:walk",
      clientKey,
      sessionKey,
      allowLlm: false,
      persist: false,
    });
    if (verdict.decision === "block") {
      await persistProxyDecision("block", joined || text, sessionKey);
      return { ok: false, status: 403, error: "Blocked by Injection Lens" };
    }
    if (verdict.decision === "sanitize") {
      decision = "sanitize";
    }
  }
  if (joined !== "") {
    const joinedDecision = sanitize(joined, detect(joined), undefined, { useClassifier: false }).decision;
    if (joinedDecision === "block") {
      await persistProxyDecision("block", joined, sessionKey);
      return { ok: false, status: 403, error: "Blocked by Injection Lens" };
    }
    if (joinedDecision === "sanitize") {
      decision = "sanitize";
    }
  }
  await persistProxyDecision(decision, joined || "empty proxy request", sessionKey);
  return { ok: true, decision };
}

async function persistProxyDecision(decision: Decision, content: string, sessionKey?: string): Promise<void> {
  const traceId = randomUUID();
  await saveTrace({
    id: traceId,
    createdAt: new Date().toISOString(),
    source: "proxy:request",
    inputChars: content.length,
    decision,
    riskScore: decision === "block" ? 100 : decision === "sanitize" ? 40 : 0,
    llmUsed: false,
    llmAvailable: false,
    totalLatencyMs: 0,
    steps: [],
    sessionKey,
    findingCategories: [],
  });
  await recordReceipt({
    kind: "scan",
    subjectId: traceId,
    decision,
    detail: { source: "proxy:request" },
    sessionKey,
  });
}
