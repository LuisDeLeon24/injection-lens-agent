import { scanContent } from "@/lib/orchestrator";
import { scanRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { clientKey } from "@/lib/rate-limit";
import { MAX_INPUT_CHARS } from "@/lib/limits";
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
  const body = parsedBody.body;

  const parsed = scanRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid scan request", 400, { issues: parsed.error.issues });
  }
  if (parsed.data.content.length === 0) {
    return jsonError("content is required", 400);
  }
  if (parsed.data.content.length > MAX_INPUT_CHARS) {
    return jsonError(`content exceeds ${MAX_INPUT_CHARS} characters`, 413);
  }

  const session = ensureSession(request);
  try {
    const verdict = await scanContent({
      ...parsed.data,
      clientKey: clientKey(request),
      sessionKey: session.sessionKey,
      allowLlm: true,
    });
    return withSessionCookie(Response.json(verdict), session.setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    return withSessionCookie(jsonError(`Fail-closed: the scan was not allowed. ${message}`, 500), session.setCookie);
  }
}
