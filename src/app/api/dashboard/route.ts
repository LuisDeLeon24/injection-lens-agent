import { buildDashboard } from "@/lib/dashboard";
import { enforceRateLimit, jsonError } from "@/lib/http";
import { ensureSession, withSessionCookie } from "@/lib/session";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  const session = ensureSession(request);
  try {
    const snapshot = await buildDashboard(session.sessionKey);
    return withSessionCookie(Response.json(snapshot), session.setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dashboard failed";
    return withSessionCookie(jsonError(`Fail-closed: ${message}`, 500), session.setCookie);
  }
}
