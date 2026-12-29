import { getTrace } from "@/lib/store";
import { enforceReadRateLimit, failClosedError, jsonError } from "@/lib/http";
import { missingRecordMessage } from "@/lib/receipts";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const limited = enforceReadRateLimit(request);
  if (limited) {
    return limited;
  }
  const session = ensureSession(request);
  const { id } = await context.params;
  if (!id) {
    return withSessionCookie(jsonError("Trace id is required", 400), session.setCookie);
  }
  try {
    const trace = await getTrace(id);
    if (!trace || trace.sessionKey !== session.sessionKey) {
      return withSessionCookie(jsonError(missingRecordMessage("trace"), 404), session.setCookie);
    }
    return withSessionCookie(Response.json(trace), session.setCookie);
  } catch (error) {
    return withSessionCookie(failClosedError(error, "trace lookup failed"), session.setCookie);
  }
}
