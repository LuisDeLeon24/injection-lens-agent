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

type StreamAccount = {
  streams: string[];
  overflow: boolean;
  unread: boolean;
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

function pdfStreams(source: string): StreamAccount {
  const streams: string[] = [];
  const objects = objectBodies(source);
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
      return { streams, overflow: false, unread: true, hasImage };
    }
    const raw = Buffer.from(source.slice(dataStart, dataStart + length), "latin1");
    const filters = filterNames(dict, objects);
    if (filters === null) {
      return { streams, overflow: false, unread: true, hasImage };
    }
    const imageOnly = filters.length > 0 && filters.every((name) => name === "DCTDecode" || name === "DCT" || name === "JPXDecode");
    const flateOnly = filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl");
    if (filters.length > 0 && !imageOnly && !flateOnly) {
      return { streams, overflow: false, unread: true, hasImage };
    }
    if (imageOnly) {
      hasImage = true;
      match = pattern.exec(source);
      continue;
    }
    if (flateOnly) {
      try {
        const remaining = MAX_DOCUMENT_INFLATED_BYTES - inflated;
        if (remaining <= 0) {
          return { streams, overflow: true, unread: false, hasImage };
        }
        const out = inflateLimited(raw, remaining);
        inflated += out.length;
        streams.push(out.toString("latin1"));
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/maxOutputLength|larger than|too large/i.test(message)) {
          return { streams, overflow: true, unread: false, hasImage };
        }
        return { streams, overflow: false, unread: true, hasImage };
      }
    } else {
      inflated += raw.length;
      if (raw.length > MAX_DOCUMENT_STREAM_BYTES || inflated > MAX_DOCUMENT_INFLATED_BYTES) {
        return { streams, overflow: true, unread: false, hasImage };
      }
      streams.push(raw.toString("latin1"));
    }
    match = pattern.exec(source);
  }
  return { streams, overflow: false, unread: false, hasImage };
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
  if (inflated.unread) {
    return fail("pdf", "A PDF stream used a filter that could not be accounted for. The file was not analyzed.");
  }
  const { extractFormFields, extractText, getDocumentProxy, getMeta, getResolvedPDFJS } = await import("unpdf");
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
    if (extracted.text.some((pageText) => pageText.trim() === "")) {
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
      }
    }
    const fields = await extractFormFields(pdf);
    for (const field of fields) {
      if (typeof field.value === "string" && field.value.trim() !== "") {
        extraText.push(field.value);
      }
    }
    const hidden = inflated.streams.flatMap((stream) => extractPdfText(stream).hidden);
    const text = [extracted.text.join("\n"), ...extraText, ...Object.values(metadata)].join("\n").trim();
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
