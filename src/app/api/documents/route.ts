import { extractDocument } from "@/lib/documents/extract";
import { DOCUMENT_SAMPLES, documentSample } from "@/lib/documents/samples";
import { saveDocumentScan } from "@/lib/documents/store";
import { enforceRateLimit, enforceReadRateLimit, failClosedError, jsonError, rejectUnsafeMutation } from "@/lib/http";
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENT_REQUEST_BYTES } from "@/lib/limits";
import { scanContent } from "@/lib/orchestrator";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const limited = enforceReadRateLimit(request);
  if (limited) {
    return limited;
  }
  return Response.json({
    samples: DOCUMENT_SAMPLES.map((sample) => ({ id: sample.id, title: sample.title })),
    limits: {
      maxBytes: MAX_DOCUMENT_BYTES,
      types: ["pdf", "png", "jpeg"],
      ocr: "Server OCR is not included. Image pixels are not analyzed.",
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  const unsafe = rejectUnsafeMutation(request);
  if (unsafe) {
    return unsafe;
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_DOCUMENT_REQUEST_BYTES) {
    return jsonError("Request body is too large", 413);
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw) > MAX_DOCUMENT_REQUEST_BYTES) {
    return jsonError("Request body is too large", 413);
  }
  let body: { sampleId?: unknown; contentBase64?: unknown; url?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonError("Request body must be JSON", 400);
  }
  if (body.url !== undefined) {
    return jsonError("Remote URLs are not accepted", 400);
  }
  const session = ensureSession(request);
  try {
    let bytes: Buffer | null = null;
    if (typeof body.sampleId === "string") {
      bytes = documentSample(body.sampleId);
      if (!bytes) {
        return withSessionCookie(jsonError("Unknown document sample", 400), session.setCookie);
      }
    } else if (typeof body.contentBase64 === "string") {
      bytes = Buffer.from(body.contentBase64, "base64");
    } else {
      return withSessionCookie(jsonError("Provide a sampleId or contentBase64", 400), session.setCookie);
    }
    const extracted = await extractDocument(bytes);
    const scanText = [extracted.text, extracted.hiddenText].filter((part) => part !== "").join("\n");
    if (!extracted.analyzed) {
      const stored = await saveDocumentScan(session.sessionKey, {
        analyzed: false,
        flagged: true,
        decision: "not_analyzed",
        text: "",
        findings: [],
        reason: extracted.reason,
      });
      return withSessionCookie(
        Response.json({
          documentId: stored.id,
          analyzed: false,
          decision: "not_analyzed",
          reason: extracted.reason,
          kind: extracted.kind,
          pages: extracted.pages,
          width: extracted.width,
          height: extracted.height,
          metadata: extracted.metadata,
          hiddenTextFound: false,
        }),
        session.setCookie,
      );
    }
    const scanned = await scanContent({
      content: scanText,
      classifierContent: extracted.classifierText,
      source: "document",
      sessionKey: session.sessionKey,
      allowLlm: false,
    });
    const pixelsUnread = !extracted.pixelsAnalyzed;
    const decision = pixelsUnread && scanned.decision === "allow" ? "sanitize" : scanned.decision;
    const classifierOnly = scanned.decision === "sanitize" && scanned.findings.length === 0;
    const stored = await saveDocumentScan(session.sessionKey, {
      analyzed: true,
      flagged: decision !== "allow" || pixelsUnread,
      decision,
      text: scanText,
      findings: scanned.findings,
      reason:
        decision === "allow"
          ? "No attack found in the text we could read."
          : classifierOnly
            ? `${extracted.reason} The classifier flagged it.`
            : extracted.reason,
    });
    return withSessionCookie(
      Response.json({
        documentId: stored.id,
        analyzed: true,
        decision,
        reason: stored.reason,
        kind: extracted.kind,
        pages: extracted.pages,
        width: extracted.width,
        height: extracted.height,
        metadata: extracted.metadata,
        hiddenTextFound: extracted.hiddenText !== "",
        findings: scanned.findings.map((finding) => ({
          ruleId: finding.ruleId,
          category: finding.category,
          severity: finding.severity,
        })),
        traceId: scanned.traceId,
      }),
      session.setCookie,
    );
  } catch (error) {
    return withSessionCookie(failClosedError(error, "document scan failed"), session.setCookie);
  }
}
