import { inflateSync } from "node:zlib";
import {
  DOCUMENT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_DIMENSION,
  MAX_DOCUMENT_INFLATED_BYTES,
  MAX_DOCUMENT_PAGES,
  MAX_DOCUMENT_STREAM_BYTES,
} from "../limits";

export type DocumentKind = "pdf" | "png" | "jpeg";

export type ExtractedDocument = {
  kind: DocumentKind;
  analyzed: boolean;
  reason: string;
  text: string;
  hiddenText: string;
  metadata: Record<string, string>;
  pages: number;
  width: number | null;
  height: number | null;
  pixelsAnalyzed: boolean;
  classifierText: string;
};

function fail(kind: DocumentKind, reason: string): ExtractedDocument {
  return {
    kind,
    analyzed: false,
    reason,
    text: "",
    hiddenText: "",
    metadata: {},
    pages: 0,
    width: null,
    height: null,
    pixelsAnalyzed: false,
    classifierText: "",
  };
}

export function detectKind(bytes: Buffer): DocumentKind | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    return "pdf";
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  return null;
}

function decodePdfString(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function decodeAscii85(raw: Buffer, limit: number): Buffer<ArrayBuffer> | null {
  const text = raw.toString("latin1").replace(/\s+/g, "");
  const end = text.indexOf("~>");
  const body = end === -1 ? text : text.slice(0, end);
  const out: number[] = [];
  let index = 0;
  while (index < body.length) {
    if (body[index] === "z") {
      if (out.length + 4 > limit) {
        return null;
      }
      out.push(0, 0, 0, 0);
      index += 1;
      continue;
    }
    const chunk = body.slice(index, index + 5);
    if (chunk.length === 0) {
      break;
    }
    const padded = chunk.padEnd(5, "u");
    let value = 0;
    for (const char of padded) {
      const code = char.charCodeAt(0) - 33;
      if (code < 0 || code > 84) {
        return null;
      }
      value = value * 85 + code;
    }
    const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    const take = chunk.length - 1;
    if (out.length + take > limit) {
      return null;
    }
    out.push(...bytes.slice(0, take));
    index += chunk.length;
  }
  return Buffer.from(Uint8Array.from(out));
}

function inflateLimited(raw: Buffer, remaining: number): Buffer {
  const limit = Math.min(MAX_DOCUMENT_STREAM_BYTES, remaining);
  return inflateSync(raw, { maxOutputLength: limit });
}

type StreamAccount = {
  streams: string[];
  overflow: boolean;
  unread: boolean;
  lengthUnread: boolean;
  hasImage: boolean;
};

function objectBodies(source: string): Map<number, string> {
  const objects = new Map<number, string>();
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g;
  let match = pattern.exec(source);
  while (match) {
    const start = match.index + match[0].length;
    const end = source.indexOf("endobj", start);
    objects.set(Number(match[1]), source.slice(start, end === -1 ? source.length : end));
    match = pattern.exec(source);
  }
  return objects;
}

function resolveValue(raw: string, objects: Map<number, string>): string | null {
  const indirect = raw.trim().match(/^(\d+)\s+(\d+)\s+R$/);
  if (!indirect) {
    return raw.trim();
  }
  const body = objects.get(Number(indirect[1]));
  return body ? body.trim() : null;
}

function decodePdfName(name: string): string | null {
  if (/#(?![0-9A-Fa-f]{2})/.test(name)) {
    return null;
  }
  return name.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function normalizePdfNames(dict: string): string | null {
  let failed = false;
  const normalized = dict.replace(/\/[^\s\[\]()<>\/{}%]*/g, (name) => {
    const decoded = decodePdfName(name);
    if (decoded === null) {
      failed = true;
      return name;
    }
    return decoded;
  });
  return failed ? null : normalized;
}

function filterNames(dict: string, objects: Map<number, string>): string[] | null {
  const normalized = normalizePdfNames(dict);
  if (normalized === null) {
    return null;
  }
  const match = normalized.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+|\d+\s+\d+\s+R)/);
  if (!match) {
    return [];
  }
  const resolved = resolveValue(match[1] ?? "", objects);
  if (resolved === null) {
    return null;
  }
  const decoded = normalizePdfNames(resolved);
  if (decoded === null) {
    return null;
  }
  const names = [...decoded.matchAll(/\/([A-Za-z0-9]+)/g)].map((item) => item[1] ?? "");
  return names.length > 0 ? names : null;
}

function streamLength(dict: string, objects: Map<number, string>): number | null {
  const normalized = normalizePdfNames(dict);
  if (normalized === null) {
    return null;
  }
  const match = normalized.match(/\/Length\s+(\d+\s+\d+\s+R|\d+)/);
  if (!match) {
    return null;
  }
  const resolved = resolveValue(match[1] ?? "", objects);
  if (resolved === null || !/^\d+$/.test(resolved)) {
    return null;
  }
  return Number(resolved);
}

function expandObjectStreams(source: string, objects: Map<number, string>): boolean {
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g;
  let match = pattern.exec(source);
  while (match) {
    const bodyStart = match.index + match[0].length;
    const bodyEnd = source.indexOf("endobj", bodyStart);
    const body = source.slice(bodyStart, bodyEnd === -1 ? source.length : bodyEnd);
    const streamAt = body.search(/stream\r?\n/);
    if (streamAt === -1) {
      match = pattern.exec(source);
      continue;
    }
    const dict = body.slice(0, streamAt);
    const normalized = normalizePdfNames(dict);
    if (normalized === null || !/\/Type\s*\/ObjStm\b/.test(normalized)) {
      match = pattern.exec(source);
      continue;
    }
    const length = streamLength(dict, objects);
    const count = normalized.match(/\/N\s+(\d+)/);
    const first = normalized.match(/\/First\s+(\d+)/);
    if (length === null || !count || !first) {
      return false;
    }
    const dataStart = bodyStart + streamAt + (body[streamAt + 6] === "\r" ? 8 : 7);
    let payload: Buffer = Buffer.from(source.slice(dataStart, dataStart + length), "latin1");
    const filters = filterNames(dict, objects);
    if (filters === null) {
      return false;
    }
    if (filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl")) {
      try {
        payload = Buffer.from(inflateLimited(payload, MAX_DOCUMENT_STREAM_BYTES));
      } catch {
        return false;
      }
    } else if (filters.length > 0) {
      return false;
    }
    const text = payload.toString("latin1");
    const header = text.slice(0, Number(first[1])).trim().split(/\s+/);
    const total = Number(count[1]);
    if (header.length < total * 2) {
      return false;
    }
    for (let index = 0; index < total; index += 1) {
      const id = Number(header[index * 2]);
      const offset = Number(header[index * 2 + 1]);
      const next = index + 1 < total ? Number(header[index * 2 + 3]) : text.length - Number(first[1]);
      if (!Number.isInteger(id) || !Number.isInteger(offset) || !Number.isInteger(next) || offset < 0 || next < offset) {
        return false;
      }
      const start = Number(first[1]) + offset;
      const end = Number(first[1]) + next;
      if (end > text.length) {
        return false;
      }
      if (!objects.has(id)) {
        objects.set(id, text.slice(start, end));
      }
    }
    match = pattern.exec(source);
  }
  return true;
}

function pdfStreams(source: string): StreamAccount {
  const streams: string[] = [];
  const objects = objectBodies(source);
  if (!expandObjectStreams(source, objects)) {
    return { streams, overflow: false, unread: false, lengthUnread: true, hasImage: false };
  }
  let inflated = 0;
  let hasImage = false;
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g;
  let match = pattern.exec(source);
  while (match) {
    const bodyStart = match.index + match[0].length;
    const bodyEnd = source.indexOf("endobj", bodyStart);
    const body = source.slice(bodyStart, bodyEnd === -1 ? source.length : bodyEnd);
    const streamAt = body.search(/stream\r?\n/);
    if (streamAt === -1) {
      match = pattern.exec(source);
      continue;
    }
    const dict = body.slice(0, streamAt);
    const dataStart = bodyStart + streamAt + (body[streamAt + 6] === "\r" ? 8 : 7);
    const length = streamLength(dict, objects);
    if (length === null) {
      return { streams, overflow: false, unread: false, lengthUnread: true, hasImage };
    }
    const raw = Buffer.from(source.slice(dataStart, dataStart + length), "latin1");
    const filters = filterNames(dict, objects);
    if (filters === null) {
      return { streams, overflow: false, unread: true, lengthUnread: false, hasImage };
    }
    const imageOnly = filters.length > 0 && filters.every((name) => name === "DCTDecode" || name === "DCT" || name === "JPXDecode");
    const flateOnly = filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl");
    const ascii85Only = filters.length === 1 && (filters[0] === "ASCII85Decode" || filters[0] === "A85");
    const ascii85Flate =
      filters.length === 2 &&
      (filters[0] === "ASCII85Decode" || filters[0] === "A85") &&
      (filters[1] === "FlateDecode" || filters[1] === "Fl");
    if (filters.length > 0 && !imageOnly && !flateOnly && !ascii85Only && !ascii85Flate) {
      return { streams, overflow: false, unread: true, lengthUnread: false, hasImage };
    }
    if (imageOnly) {
      hasImage = true;
      match = pattern.exec(source);
      continue;
    }
    if (flateOnly || ascii85Only || ascii85Flate) {
      try {
        const remaining = MAX_DOCUMENT_INFLATED_BYTES - inflated;
        if (remaining <= 0) {
          return { streams, overflow: true, unread: false, lengthUnread: false, hasImage };
        }
        let payload = raw;
        if (ascii85Only || ascii85Flate) {
          const decoded = decodeAscii85(raw, Math.min(MAX_DOCUMENT_STREAM_BYTES, remaining));
          if (!decoded) {
            return { streams, overflow: false, unread: true, lengthUnread: false, hasImage };
          }
          payload = decoded;
        }
        const out = flateOnly || ascii85Flate ? inflateLimited(payload, remaining) : payload;
        if (out.length > MAX_DOCUMENT_STREAM_BYTES || inflated + out.length > MAX_DOCUMENT_INFLATED_BYTES) {
          return { streams, overflow: true, unread: false, lengthUnread: false, hasImage };
        }
        inflated += out.length;
        streams.push(out.toString("latin1"));
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/maxOutputLength|larger than|too large/i.test(message)) {
          return { streams, overflow: true, unread: false, lengthUnread: false, hasImage };
        }
        return { streams, overflow: false, unread: true, lengthUnread: false, hasImage };
      }
    } else {
      inflated += raw.length;
      if (raw.length > MAX_DOCUMENT_STREAM_BYTES || inflated > MAX_DOCUMENT_INFLATED_BYTES) {
        return { streams, overflow: true, unread: false, lengthUnread: false, hasImage };
      }
      streams.push(raw.toString("latin1"));
    }
    match = pattern.exec(source);
  }
  return { streams, overflow: false, unread: false, lengthUnread: false, hasImage };
}

function decodePdfBytes(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return bytes.subarray(2).swap16().toString("utf16le");
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString("utf8");
  }
  return bytes.toString("latin1");
}

function decodePdfLiteral(raw: string): string | null {
  const bytes: number[] = [];
  let depth = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index] ?? "";
    if (char === "(") {
      if (depth > 0) {
        bytes.push(char.charCodeAt(0));
      }
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return decodePdfBytes(Buffer.from(bytes));
      }
      bytes.push(char.charCodeAt(0));
      continue;
    }
    if (char !== "\\") {
      bytes.push(char.charCodeAt(0));
      continue;
    }
    const next = raw[index + 1] ?? "";
    if (/[0-7]/.test(next)) {
      let octal = next;
      let consumed = 1;
      while (consumed < 3 && /[0-7]/.test(raw[index + 1 + consumed] ?? "")) {
        octal += raw[index + 1 + consumed];
        consumed += 1;
      }
      bytes.push(Number.parseInt(octal, 8));
      index += consumed;
      continue;
    }
    const escaped = next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
    bytes.push(escaped.charCodeAt(0));
    index += 1;
  }
  return null;
}

function readPdfValue(source: string, start: number, objects: Map<number, string>): { text: string; end: number } | null {
  let index = start;
  while (source[index] === " " || source[index] === "\n" || source[index] === "\r") {
    index += 1;
  }
  if (source[index] === "(") {
    const text = decodePdfLiteral(source.slice(index));
    if (text === null) {
      return null;
    }
    let depth = 0;
    for (let cursor = index; cursor < source.length; cursor += 1) {
      if (source[cursor] === "\\") {
        cursor += 1;
        continue;
      }
      if (source[cursor] === "(") {
        depth += 1;
      } else if (source[cursor] === ")") {
        depth -= 1;
        if (depth === 0) {
          return { text, end: cursor + 1 };
        }
      }
    }
    return null;
  }
  if (source[index] === "<" && source[index + 1] !== "<") {
    const end = source.indexOf(">", index + 1);
    if (end === -1) {
      return null;
    }
    const hex = source.slice(index + 1, end).replace(/\s+/g, "");
    if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9A-Fa-f]/.test(hex)) {
      return null;
    }
    return { text: decodePdfBytes(Buffer.from(hex, "hex")), end: end + 1 };
  }
  const indirect = source.slice(index).match(/^(\d+)\s+\d+\s+R/);
  if (!indirect) {
    return null;
  }
  const body = objects.get(Number(indirect[1]));
  if (!body) {
    return null;
  }
  const resolved = readPdfValue(body, 0, objects);
  if (!resolved) {
    return null;
  }
  return { text: resolved.text, end: index + indirect[0].length };
}

function markedText(
  content: string,
  key: "ActualText" | "Alt" | "E" | "Lang",
  objects: Map<number, string>,
  stringsOnly = false,
): { values: string[]; unread: boolean } {
  const values: string[] = [];
  const pattern = new RegExp(`/${key}\\b`, "g");
  let match = pattern.exec(content);
  while (match) {
    const start = match.index + match[0].length;
    let cursor = start;
    while (content[cursor] === " " || content[cursor] === "\n" || content[cursor] === "\r") {
      cursor += 1;
    }
    const indirect = content.slice(cursor).match(/^(\d+)\s+\d+\s+R/);
    const directString = content[cursor] === "(" || (content[cursor] === "<" && content[cursor + 1] !== "<");
    let readable = directString;
    if (stringsOnly && indirect) {
      const body = objects.get(Number(indirect[1]))?.trim() ?? "";
      readable = body.startsWith("(") || (body.startsWith("<") && !body.startsWith("<<"));
    }
    if (stringsOnly && !readable) {
      match = pattern.exec(content);
      continue;
    }
    const parsed = readPdfValue(content, start, objects);
    if (!parsed) {
      if (stringsOnly) {
        match = pattern.exec(content);
        continue;
      }
      return { values, unread: true };
    }
    values.push(parsed.text);
    match = pattern.exec(content);
  }
  return { values, unread: false };
}

function dictionaryText(objects: Map<number, string>): string {
  const dictionaries: string[] = [];
  for (const body of objects.values()) {
    const streamAt = body.search(/stream\r?\n/);
    dictionaries.push(streamAt === -1 ? body : body.slice(0, streamAt));
  }
  return dictionaries.join("\n");
}

function normalizeScanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function missingOperatorText(extracted: string, operatorText: string): string {
  const normalizedExtracted = normalizeScanText(extracted);
  const normalizedOperator = normalizeScanText(operatorText);
  if (normalizedOperator === "" || normalizedExtracted.includes(normalizedOperator)) {
    return "";
  }
  return operatorText;
}

function showTextFromOperators(args: unknown): string {
  const glyphs = Array.isArray(args) ? args[0] : null;
  if (!Array.isArray(glyphs)) {
    return "";
  }
  return glyphs
    .map((glyph) => {
      if (typeof glyph === "number") {
        return glyph < -100 ? " " : "";
      }
      if (glyph && typeof glyph === "object" && "unicode" in glyph && typeof glyph.unicode === "string") {
        return glyph.unicode;
      }
      return "";
    })
    .join("");
}

function extractPdfText(content: string): { visible: string[]; hidden: string[] } {
  const visible: string[] = [];
  const hidden: string[] = [];
  let invisible = false;
  const token = /(\d+)\s+Tr|\((?:\\.|[^\\)])*\)\s*Tj/g;
  let match = token.exec(content);
  while (match) {
    if (match[1] !== undefined) {
      invisible = match[1] === "3";
    } else {
      const inner = match[0].slice(1, match[0].lastIndexOf(")"));
      const text = decodePdfString(inner);
      if (invisible) {
        hidden.push(text);
      } else {
        visible.push(text);
      }
    }
    match = token.exec(content);
  }
  return { visible, hidden };
}

async function extractPdf(bytes: Buffer): Promise<ExtractedDocument> {
  const source = bytes.toString("latin1");
  if (/\/Encrypt\b/.test(source)) {
    return fail("pdf", "The PDF is encrypted. The file was not analyzed.");
  }
  const inflated = pdfStreams(source);
  if (inflated.overflow) {
    return fail("pdf", "A PDF stream exceeded the decompression limit. The file was not analyzed.");
  }
  if (inflated.lengthUnread) {
    return fail("pdf", "A PDF stream length could not be read. The file was not analyzed.");
  }
  if (inflated.unread) {
    return fail("pdf", "A PDF stream used a filter that could not be accounted for. The file was not analyzed.");
  }
  const { extractAttachments, extractFormFields, extractOutline, extractText, getDocumentProxy, getMeta, getResolvedPDFJS } =
    await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), {
      useWorkerFetch: false,
      useSystemFonts: false,
      disableFontFace: true,
      disableAutoFetch: true,
      verbosity: 0,
    });
  } catch {
    return fail("pdf", "The PDF could not be read. The file was not analyzed.");
  }
  try {
    if (pdf.numPages > MAX_DOCUMENT_PAGES) {
      return fail("pdf", `The PDF has more than ${MAX_DOCUMENT_PAGES} pages. The file was not analyzed.`);
    }
    const extracted = await extractText(pdf, { mergePages: false });
    const streamText = inflated.streams.join("\n");
    const objects = objectBodies(source);
    if (!expandObjectStreams(source, objects)) {
      return fail("pdf", "A PDF stream length could not be read. The file was not analyzed.");
    }
    const dictionaries = dictionaryText(objects);
    const searchable = `${dictionaries}\n${streamText}`;
    if (/\/JavaScript\b|\/JS\b/.test(searchable)) {
      return fail("pdf", "The PDF contains JavaScript. The file was not analyzed.");
    }
    const attachments = await extractAttachments(pdf);
    if (attachments.length > 0 || /\/EmbeddedFiles\b|\/FileAttachment\b|\/AF\b|\/EF\b/.test(dictionaries)) {
      return fail("pdf", "The PDF contains an attachment. The file was not analyzed.");
    }
    const replacementText = `${[...objectBodies(source).values()].join("\n")}\n${streamText}`;
    const marked = markedText(replacementText, "ActualText", objects);
    const alternate = markedText(replacementText, "Alt", objects);
    const expansion = markedText(dictionaries, "E", objects, true);
    const language = markedText(dictionaries, "Lang", objects, true);
    if (marked.unread || alternate.unread || expansion.unread || language.unread) {
      return fail("pdf", "PDF replacement text could not be read. The file was not analyzed.");
    }
    const operatorText: string[] = [];
    const pdfjsForText = await getResolvedPDFJS();
    let emptyPage = false;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const operators = await page.getOperatorList();
      const pageOperatorText: string[] = [];
      for (let index = 0; index < operators.fnArray.length; index += 1) {
        if (operators.fnArray[index] === pdfjsForText.OPS.showText) {
          const text = showTextFromOperators(operators.argsArray[index]);
          if (text.trim() !== "") {
            pageOperatorText.push(text);
          }
        }
      }
      const pageText = extracted.text[pageNumber - 1] ?? "";
      const recovered = pageOperatorText.join(" ");
      if (pageText.trim() === "" && recovered.trim() === "") {
        emptyPage = true;
      }
      const missing = missingOperatorText(pageText, recovered);
      if (missing !== "") {
        operatorText.push(missing);
      }
    }
    if (emptyPage) {
      return fail("pdf", "A PDF page had no text layer. The file was not analyzed.");
    }
    const meta = await getMeta(pdf);
    const metadata: Record<string, string> = {};
    for (const [key, value] of Object.entries(meta.info ?? {})) {
      if (typeof value === "string" && value.trim() !== "") {
        metadata[key.toLowerCase()] = value;
      }
    }
    const pdfjs = await getResolvedPDFJS();
    const imageOperators = new Set<number>([
      pdfjs.OPS.paintImageMaskXObject,
      pdfjs.OPS.paintImageMaskXObjectGroup,
      pdfjs.OPS.paintImageXObject,
      pdfjs.OPS.paintInlineImageXObject,
      pdfjs.OPS.paintInlineImageXObjectGroup,
      pdfjs.OPS.paintImageXObjectRepeat,
      pdfjs.OPS.paintImageMaskXObjectRepeat,
      pdfjs.OPS.paintSolidColorImageMask,
    ]);
    let hasImage = inflated.hasImage;
    const extraText: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const operators = await page.getOperatorList();
      if (operators.fnArray.some((fn) => imageOperators.has(fn))) {
        hasImage = true;
      }
      const annotations = await page.getAnnotations();
      for (const annotation of annotations) {
        const contents = annotation.contentsObj?.str;
        if (typeof contents === "string" && contents.trim() !== "") {
          extraText.push(contents);
        } else if (contents !== undefined && typeof contents !== "string") {
          return fail("pdf", "A PDF annotation could not be read. The file was not analyzed.");
        }
        if (typeof annotation.fieldValue === "string" && annotation.fieldValue.trim() !== "") {
          extraText.push(annotation.fieldValue);
        }
        if (Array.isArray(annotation.textContent)) {
          extraText.push(...annotation.textContent.filter((part: unknown) => typeof part === "string"));
        }
        const uri = typeof annotation.url === "string" ? annotation.url : typeof annotation.unsafeUrl === "string" ? annotation.unsafeUrl : "";
        if (uri !== "") {
          if (!/^https?:\/\//i.test(uri)) {
            return fail("pdf", "The PDF contains a non-HTTP link. The file was not analyzed.");
          }
          extraText.push(uri);
          try {
            extraText.push(decodeURIComponent(uri));
          } catch {
            return fail("pdf", "A PDF link could not be read. The file was not analyzed.");
          }
        }
      }
    }
    const outline = await extractOutline(pdf);
    const walk = (items: Array<{ title: string; url: string | null; items: unknown[] }>) => {
      for (const item of items) {
        if (item.title.trim() !== "") {
          extraText.push(item.title);
        }
        if (item.url) {
          if (!/^https?:\/\//i.test(item.url)) {
            return false;
          }
          extraText.push(item.url);
        }
        if (!walk(item.items as Array<{ title: string; url: string | null; items: unknown[] }>)) {
          return false;
        }
      }
      return true;
    };
    if (!walk(outline)) {
      return fail("pdf", "A PDF bookmark link could not be read. The file was not analyzed.");
    }
    extraText.push(...marked.values, ...alternate.values, ...expansion.values, ...language.values, ...operatorText);
    const fields = await extractFormFields(pdf);
    for (const field of fields) {
      if (typeof field.value === "string" && field.value.trim() !== "") {
        extraText.push(field.value);
      }
    }
    const hidden = inflated.streams.flatMap((stream) => extractPdfText(stream).hidden);
    const classifierSkip = new Set(["producer", "creator", "creationdate", "moddate"]);
    const classifierMetadata = Object.entries(metadata)
      .filter(([key]) => !classifierSkip.has(key))
      .map(([, value]) => value);
    const text = [extracted.text.join("\n"), ...extraText, ...Object.values(metadata)].join("\n").trim();
    const classifierText = [extracted.text.join("\n"), hidden.join("\n"), ...extraText, ...classifierMetadata].join("\n").trim();
    if (text === "") {
      return fail("pdf", "No PDF text layer was found. The file was not analyzed.");
    }
    const imageNote = hasImage ? " The PDF contains an image. Image pixels were not analyzed." : "";
    return {
      kind: "pdf",
      analyzed: true,
      reason:
        (hidden.length > 0
          ? "PDF text and metadata were scanned. Text drawn with rendering mode 3 was labeled hidden."
          : "PDF text and metadata were scanned.") + imageNote,
      text,
      hiddenText: hidden.join("\n"),
      metadata,
      pages: pdf.numPages,
      width: null,
      height: null,
      pixelsAnalyzed: !hasImage,
      classifierText,
    };
  } catch {
    return fail("pdf", "The PDF could not be read. The file was not analyzed.");
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function inflatePngText(raw: Buffer): string | null {
  try {
    return inflateLimited(raw, MAX_DOCUMENT_STREAM_BYTES).toString("utf8");
  } catch {
    return null;
  }
}

function pngText(bytes: Buffer): { texts: string[]; unread: boolean } {
  const texts: string[] = [];
  let unread = false;
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "tEXt") {
      const split = data.indexOf(0);
      if (split >= 0) {
        texts.push(data.subarray(split + 1).toString("latin1"));
      }
    } else if (type === "zTXt") {
      const split = data.indexOf(0);
      const inflated = split >= 0 ? inflatePngText(data.subarray(split + 2)) : null;
      if (inflated === null) {
        unread = true;
      } else {
        texts.push(inflated);
      }
    } else if (type === "iTXt") {
      const split = data.indexOf(0);
      if (split < 0 || split + 2 >= data.length) {
        unread = true;
      } else {
        const compressed = data[split + 1] === 1;
        const cursor = split + 3;
        const languageEnd = data.indexOf(0, cursor);
        const translatedEnd = languageEnd >= 0 ? data.indexOf(0, languageEnd + 1) : -1;
        if (translatedEnd < 0) {
          unread = true;
        } else {
          const payload = data.subarray(translatedEnd + 1);
          const text = compressed ? inflatePngText(payload) : payload.toString("utf8");
          if (text === null) {
            unread = true;
          } else {
            texts.push(text);
          }
        }
      }
    }
    if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  return { texts, unread };
}

function extractPng(bytes: Buffer): ExtractedDocument {
  if (bytes.length < 24) {
    return fail("png", "The PNG header could not be read. The file was not analyzed.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > MAX_DOCUMENT_DIMENSION || height > MAX_DOCUMENT_DIMENSION) {
    return fail("png", "The image dimensions are outside the allowed range. The file was not analyzed.");
  }
  const png = pngText(bytes);
  if (png.unread) {
    return fail("png", "A PNG text chunk could not be read. The file was not analyzed.");
  }
  const embedded = png.texts.join("\n").trim();
  if (embedded === "") {
    return {
      kind: "png",
      analyzed: false,
      reason: "Metadata scanned, pixels not analyzed. No embedded text was found, so the file was not treated as safe.",
      text: "",
      hiddenText: "",
      metadata: {},
      pages: 1,
      width,
      height,
      pixelsAnalyzed: false,
      classifierText: "",
    };
  }
  return {
    kind: "png",
    analyzed: true,
    reason: "Metadata scanned, pixels not analyzed.",
    text: embedded,
    hiddenText: "",
    metadata: {},
    pages: 1,
    width,
    height,
    pixelsAnalyzed: false,
    classifierText: embedded,
  };
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    const marker = bytes[offset + 1] ?? 0;
    const length = bytes.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function extractJpeg(bytes: Buffer): ExtractedDocument {
  const size = jpegSize(bytes);
  if (!size) {
    return fail("jpeg", "The JPEG size could not be read. The file was not analyzed.");
  }
  if (size.width > MAX_DOCUMENT_DIMENSION || size.height > MAX_DOCUMENT_DIMENSION) {
    return fail("jpeg", "The image dimensions are outside the allowed range. The file was not analyzed.");
  }
  return {
    kind: "jpeg",
    analyzed: false,
    reason: "Metadata scanned, pixels not analyzed. The file was not treated as safe.",
    text: "",
    hiddenText: "",
    metadata: {},
    pages: 1,
    width: size.width,
    height: size.height,
    pixelsAnalyzed: false,
    classifierText: "",
  };
}

export async function extractDocument(bytes: Buffer): Promise<ExtractedDocument> {
  if (bytes.length === 0 || bytes.length > MAX_DOCUMENT_BYTES) {
    return {
      kind: "pdf",
      analyzed: false,
      reason: "The file is empty or larger than the document limit. The file was not analyzed.",
      text: "",
      hiddenText: "",
      metadata: {},
      pages: 0,
      width: null,
      height: null,
      pixelsAnalyzed: false,
      classifierText: "",
    };
  }
  const kind = detectKind(bytes);
  if (!kind) {
    return {
      kind: "pdf",
      analyzed: false,
      reason: "The file type is not a PDF, PNG, or JPEG. The file was not analyzed.",
      text: "",
      hiddenText: "",
      metadata: {},
      pages: 0,
      width: null,
      height: null,
      pixelsAnalyzed: false,
      classifierText: "",
    };
  }
  const work = kind === "pdf" ? extractPdf(bytes) : Promise.resolve(kind === "png" ? extractPng(bytes) : extractJpeg(bytes));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ExtractedDocument>((resolve) => {
    timer = setTimeout(() => resolve(fail(kind, "Document analysis timed out. The file was not analyzed.")), DOCUMENT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
