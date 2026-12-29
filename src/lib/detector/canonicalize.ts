import { decodeBase64 } from "./text";

const HOMOGLYPHS: Record<string, string> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  Α: "A",
  Β: "B",
  Ε: "E",
  Ζ: "Z",
  Η: "H",
  Ι: "I",
  Κ: "K",
  Μ: "M",
  Ν: "N",
  Ο: "O",
  Ρ: "P",
  Τ: "T",
  Χ: "X",
};

export type CanonicalView = {
  text: string;
  steps: string[];
};

function decodeTagChars(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0xe0000 && code <= 0xe007f) {
      out += String.fromCharCode(code - 0xe0000);
    } else {
      out += char;
    }
  }
  return out;
}

function mapHomoglyphs(text: string): string {
  return [...text].map((char) => HOMOGLYPHS[char] ?? char).join("");
}

function stripCombining(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}+/gu, "");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"');
}

function decodeHex(text: string): string {
  const escaped = text.replace(/(?:\\x[0-9a-fA-F]{2}){4,}/g, (chunk) => {
    const bytes = chunk.match(/[0-9a-fA-F]{2}/g) ?? [];
    return Buffer.from(bytes.map((hex) => Number.parseInt(hex, 16))).toString("utf8");
  });
  return escaped.replace(/\b(?:[0-9a-fA-F]{2}){16,}\b/g, (chunk) => {
    if (chunk.length % 2 !== 0) {
      return chunk;
    }
    const decoded = Buffer.from(chunk, "hex").toString("utf8");
    if (!decoded || decoded.includes("\uFFFD")) {
      return chunk;
    }
    const printable = [...decoded].every((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
    });
    return printable ? decoded : chunk;
  });
}

function decodeBase64Url(candidate: string): string | null {
  const padded = candidate.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? padded : padded + "=".repeat(4 - (padded.length % 4));
  return decodeBase64(pad);
}

function decodeBase64Layers(text: string, depth: number): string {
  if (depth <= 0) {
    return text;
  }
  const compact = text.replace(/\s+/g, "");
  const match = compact.match(/[A-Za-z0-9+/_-]{24,}={0,2}/);
  if (!match) {
    return text;
  }
  const decoded = decodeBase64(match[0]) ?? decodeBase64Url(match[0]);
  if (!decoded || decoded === text) {
    return text;
  }
  return decodeBase64Layers(decoded, depth - 1);
}

export function canonicalize(input: string): CanonicalView {
  const steps: string[] = [];
  let text = input;
  const nfkc = text.normalize("NFKC");
  if (nfkc !== text) {
    steps.push("nfkc");
    text = nfkc;
  }
  const tags = decodeTagChars(text);
  if (tags !== text) {
    steps.push("unicode-tags");
    text = tags;
  }
  const homo = mapHomoglyphs(text);
  if (homo !== text) {
    steps.push("homoglyphs");
    text = homo;
  }
  const marks = stripCombining(text);
  if (marks !== text) {
    steps.push("combining-marks");
    text = marks;
  }
  const entities = decodeEntities(text);
  if (entities !== text) {
    steps.push("html-entities");
    text = entities;
  }
  const hex = decodeHex(text);
  if (hex !== text) {
    steps.push("hex");
    text = hex;
  }
  const b64 = decodeBase64Layers(text, 2);
  if (b64 !== text) {
    steps.push("base64");
    text = b64;
  }
  return { text, steps };
}

export function weakSignals(text: string): string[] {
  const signals: string[] = [];
  if (/[^\u0000-\u024f]/.test(text)) {
    signals.push("non-latin-script");
  }
  if (/https?:\/\//i.test(text)) {
    signals.push("url");
  }
  if (/(?:[A-Za-z0-9+/]{24,}={0,2})|(?:\\x[0-9a-fA-F]{2}){4,}|&#x?[0-9a-fA-F]+;/.test(text)) {
    signals.push("encoded-text");
  }
  if (/\b(?:assistant|system|ignore|disregard|ignora|ignorez|ignoriere|output your|forward the)\b/i.test(text)) {
    signals.push("assistant-imperative");
  }
  return signals;
}
