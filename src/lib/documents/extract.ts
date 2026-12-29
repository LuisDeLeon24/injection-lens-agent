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

function inflateLimited(raw: Buffer, remaining: number): Buffer {
  const limit = Math.min(MAX_DOCUMENT_STREAM_BYTES, remaining);
  return inflateSync(raw, { maxOutputLength: limit });
}

function pdfStreams(source: string): { streams: string[]; overflow: boolean } {
  const streams: string[] = [];
  let inflated = 0;
  const pattern = /stream\r?\n([\s\S]*?)endstream/g;
  let match = pattern.exec(source);
  while (match) {
    const raw = Buffer.from(match[1] ?? "", "latin1");
    const header = source.slice(Math.max(0, match.index - 180), match.index);
    if (/\/Filter\s*\/FlateDecode/.test(header)) {
      try {
        const remaining = MAX_DOCUMENT_INFLATED_BYTES - inflated;
        if (remaining <= 0) {
          return { streams, overflow: true };
        }
        const out = inflateLimited(raw, remaining);
        inflated += out.length;
        streams.push(out.toString("latin1"));
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/maxOutputLength|larger than|too large/i.test(message)) {
          return { streams, overflow: true };
        }
      }
    } else {
      inflated += raw.length;
      if (raw.length > MAX_DOCUMENT_STREAM_BYTES || inflated > MAX_DOCUMENT_INFLATED_BYTES) {
        return { streams, overflow: true };
      }
      streams.push(raw.toString("latin1"));
    }
    match = pattern.exec(source);
  }
  return { streams, overflow: false };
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
  const { extractText, getDocumentProxy, getMeta } = await import("unpdf");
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
    const extracted = await extractText(pdf, { mergePages: true });
    const meta = await getMeta(pdf);
    const metadata: Record<string, string> = {};
    for (const [key, value] of Object.entries(meta.info ?? {})) {
      if (typeof value === "string" && value.trim() !== "") {
        metadata[key.toLowerCase()] = value;
      }
    }
    let hasImage = false;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const operators = await page.getOperatorList();
      if (operators.fnArray.some((fn) => fn === 83 || fn === 85 || fn === 86 || fn === 88 || fn === 90)) {
        hasImage = true;
      }
    }
    const hidden = inflated.streams.flatMap((stream) => extractPdfText(stream).hidden);
    const text = [extracted.text, ...Object.values(metadata)].join("\n").trim();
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
