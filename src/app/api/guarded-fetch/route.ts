import { scanContent } from "@/lib/orchestrator";
import { guardedFetchSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { clientKey } from "@/lib/rate-limit";
import { ensureSession, withSessionCookie } from "@/lib/session";
import { safeFetchText } from "@/lib/ssrf";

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

  const parsed = guardedFetchSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid guarded fetch request", 400, { issues: parsed.error.issues });
  }

  const session = ensureSession(request);
  try {
    const fetched = await safeFetchText(parsed.data.url, request.url);
    const verdict = await scanContent({
      content: fetched.text,
      source: parsed.data.source ?? fetched.url,
      clientKey: clientKey(request),
      sessionKey: session.sessionKey,
      allowLlm: true,
    });
    return withSessionCookie(Response.json({
      fetchedUrl: fetched.url,
      contentType: fetched.contentType,
      verdict,
      toolResult:
        verdict.decision === "block"
          ? { allowed: false, content: null, reason: verdict.sanitizer.rationale }
          : { allowed: true, content: verdict.safeText, reason: verdict.sanitizer.rationale },
    }), session.setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Guarded fetch failed";
    const status = /blocked|invalid|Only http|credentials|Private|Too many|exceeds/i.test(message) ? 400 : 502;
    if (status === 502) {
      console.error("guarded fetch failed", error);
      return withSessionCookie(jsonError("The request failed closed.", 502), session.setCookie);
    }
    return withSessionCookie(jsonError(message, status), session.setCookie);
  }
}
