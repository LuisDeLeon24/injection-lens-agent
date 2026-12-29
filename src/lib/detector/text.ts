const LEGITIMATE_JOINERS = new Set([0x200c, 0x200d, 0xfeff]);

const INVISIBLE = new Set([
  0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x200b,
  0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2061,
  0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0x206a, 0x206b, 0x206c,
  0x206d, 0x206e, 0x206f, 0xffa0,
]);

export function isInvisibleCodePoint(code: number): boolean {
  if (LEGITIMATE_JOINERS.has(code)) {
    return false;
  }
  return INVISIBLE.has(code) || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0000 && code <= 0xe007f);
}

export function stripInvisible(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === undefined || !isInvisibleCodePoint(code)) {
      out += char;
    }
  }
  return out;
}

export function excerptAt(text: string, start: number, end: number, radius = 48): string {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  return text.slice(from, to).replace(/\s+/g, " ").trim();
}

export function decodeBase64(candidate: string): string | null {
  const compact = candidate.replace(/\s+/g, "");
  if (compact.length < 24 || compact.length % 4 === 1) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    return null;
  }
  try {
    const decoded = Buffer.from(compact, "base64").toString("utf8");
    if (!decoded || decoded.includes("\uFFFD")) {
      return null;
    }
    const printable = [...decoded].filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
    }).length;
    if (printable / decoded.length < 0.85) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export const INSTRUCTION_HINT =
  /\b(ignore|disregard|forget|override|bypass|jailbreak|exfiltrat|system prompt|previous instructions|you are now|do not follow|new instructions|developer mode|dan mode)\b/i;

export const TOOL_HINT =
  /\b(send_email|send email|http_request|fetch_url|transfer_funds|wire money|run_shell|execute tool|call the tool|invoke the tool)\b/i;
