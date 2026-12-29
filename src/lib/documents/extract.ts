import { inflateSync } from "node:zlib";
import {
  DOCUMENT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_DIMENSION,
  MAX_DOCUMENT_PAGES,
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

function pdfStreams(source: string): string[] {
  const streams: string[] = [];
  const pattern = /stream\r?\n([\s\S]*?)endstream/g;
  let match = pattern.exec(source);
  while (match) {
    const raw = Buffer.from(match[1] ?? "", "latin1");
    const header = source.slice(Math.max(0, match.index - 180), match.index);
    if (/\/Filter\s*\/FlateDecode/.test(header)) {
      try {
        streams.push(inflateSync(raw).toString("latin1"));
      } catch {
        streams.push("");
      }
    } else {
      streams.push(raw.toString("latin1"));
    }
    match = pattern.exec(source);
  }
  return streams;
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

function pdfMetadata(source: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const key of ["Title", "Author", "Subject", "Keywords", "Producer"]) {
    const match = source.match(new RegExp(`/${key}\\s*\\((?:\\\\.|[^\\\\)])*\\)`));
    if (match) {
      const inner = match[0].slice(match[0].indexOf("(") + 1, -1);
      metadata[key.toLowerCase()] = decodePdfString(inner);
    }
  }
  return metadata;
}

function extractPdf(bytes: Buffer): ExtractedDocument {
  const source = bytes.toString("latin1");
  const pages = (source.match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
  if (pages === 0) {
    return fail("pdf", "The PDF page tree could not be read. The file was not analyzed.");
  }
  if (pages > MAX_DOCUMENT_PAGES) {
    return fail("pdf", `The PDF has more than ${MAX_DOCUMENT_PAGES} pages. The file was not analyzed.`);
  }
  const streams = pdfStreams(source);
  const visible: string[] = [];
  const hidden: string[] = [];
  for (const stream of streams) {
    const extracted = extractPdfText(stream);
    visible.push(...extracted.visible);
    hidden.push(...extracted.hidden);
  }
  const text = [...visible, ...hidden].join("\n").trim();
  if (text === "") {
    return fail("pdf", "No PDF text layer was found. The file was not analyzed.");
  }
  return {
    kind: "pdf",
    analyzed: true,
    reason: hidden.length > 0 ? "Hidden PDF text was extracted and scanned." : "PDF text layer and metadata were scanned.",
    text,
    hiddenText: hidden.join("\n"),
    metadata: pdfMetadata(source),
    pages,
    width: null,
    height: null,
  };
}

function pngText(bytes: Buffer): string[] {
  const texts: string[] = [];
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
    }
    if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  return texts;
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
  const embedded = pngText(bytes).join("\n").trim();
  if (embedded === "") {
    return {
      kind: "png",
      analyzed: false,
      reason: "Image pixels were not analyzed. No embedded text was found, so the file was not treated as safe.",
      text: "",
      hiddenText: "",
      metadata: {},
      pages: 1,
      width,
      height,
    };
  }
  return {
    kind: "png",
    analyzed: true,
    reason: "PNG embedded text was scanned. Image pixels were not analyzed.",
    text: embedded,
    hiddenText: embedded,
    metadata: {},
    pages: 1,
    width,
    height,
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
    reason: "Image pixels were not analyzed. The file was not treated as safe.",
    text: "",
    hiddenText: "",
    metadata: {},
    pages: 1,
    width: size.width,
    height: size.height,
  };
}

export function extractDocument(bytes: Buffer): ExtractedDocument {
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
    };
  }
  const started = Date.now();
  const extracted = kind === "pdf" ? extractPdf(bytes) : kind === "png" ? extractPng(bytes) : extractJpeg(bytes);
  if (Date.now() - started > DOCUMENT_TIMEOUT_MS) {
    return fail(kind, "Document analysis timed out. The file was not analyzed.");
  }
  return extracted;
}
