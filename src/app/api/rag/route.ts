import { retrieveChunks } from "@/lib/rag/kb";
import { scanRetrievedChunks } from "@/lib/rag/scan";
import { saveRagScan } from "@/lib/rag/store";
import { ragRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  const unsafe = rejectUnsafeMutation(request);
  if (unsafe) {
    return unsafe;
  }
  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const parsed = ragRequestSchema.safeParse(parsedBody.body);
  if (!parsed.success) {
    return jsonError("Invalid RAG scan request", 400, { issues: parsed.error.issues });
  }

  const session = ensureSession(request);
  try {
    const chunks = parsed.data.chunks ?? retrieveChunks(parsed.data.query);
    if (chunks.length === 0) {
      return withSessionCookie(jsonError("No chunks were retrieved for this query", 400), session.setCookie);
    }
    const result = scanRetrievedChunks(chunks);
    const stored = await saveRagScan(session.sessionKey, parsed.data.query, result);
    return withSessionCookie(
      Response.json({
        ragId: stored.id,
        query: stored.query,
        retrieved: chunks.map((chunk) => ({ id: chunk.id, source: chunk.source })),
        ...result,
      }),
      session.setCookie,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "RAG scan failed";
    return withSessionCookie(jsonError(`Fail-closed: ${message}`, 500), session.setCookie);
  }
}
