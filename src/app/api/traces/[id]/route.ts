import { getTrace } from "@/lib/store";
import { jsonError } from "@/lib/http";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = ensureSession(request);
  const { id } = await context.params;
  if (!id) {
    return withSessionCookie(jsonError("Trace id is required", 400), session.setCookie);
  }
  const trace = await getTrace(id);
  if (!trace || trace.sessionKey !== session.sessionKey) {
    return withSessionCookie(jsonError("Trace not found", 404), session.setCookie);
  }
  return withSessionCookie(Response.json(trace), session.setCookie);
}
