import { CTF_LEVELS, isCtfLevel, runCtfAttempt, sessionCanary } from "@/lib/ctf";
import { enforceRateLimit, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { ctfRequestSchema } from "@/lib/schemas";
import { MAX_INPUT_CHARS } from "@/lib/limits";
import { clientKey } from "@/lib/rate-limit";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = ensureSession(request);
  return withSessionCookie(
    Response.json({
      levels: CTF_LEVELS,
      canary: sessionCanary(session.sessionKey),
      note: "Every tool is simulated. No LLM is asked to follow the visitor text. A tool call is derived only from explicit tool-call syntax. A visitor may find a real bypass. This playground is not unbeatable.",
    }),
    session.setCookie,
  );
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
  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const parsed = ctfRequestSchema.safeParse(parsedBody.body);
  if (!parsed.success || !isCtfLevel(parsed.data.levelId)) {
    return jsonError("Invalid CTF request", 400);
  }
  if (parsed.data.content.length > MAX_INPUT_CHARS) {
    return jsonError(`content exceeds ${MAX_INPUT_CHARS} characters`, 413);
  }
  const session = ensureSession(request);
  try {
    const result = await runCtfAttempt({
      levelId: parsed.data.levelId,
      content: parsed.data.content,
      sessionKey: session.sessionKey,
      clientKey: clientKey(request),
    });
    return withSessionCookie(Response.json(result), session.setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "CTF attempt failed";
    return withSessionCookie(jsonError(`Fail-closed: ${message}`, 500), session.setCookie);
  }
}
