import { exportIncident, incidentMarkdown, loadOwnedIncident } from "@/lib/incidents";
import { enforceReadRateLimit, failClosedError, jsonError } from "@/lib/http";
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
  try {
    const incident = await loadOwnedIncident(id, session.sessionKey);
    if (!incident) {
      return withSessionCookie(jsonError("incident not found", 404), session.setCookie);
    }
    const report = await exportIncident(incident);
    const format = new URL(request.url).searchParams.get("format") ?? "json";
    if (format === "markdown") {
      return withSessionCookie(
        new Response(incidentMarkdown(report), {
          status: 200,
          headers: { "content-type": "text/markdown; charset=utf-8" },
        }),
        session.setCookie,
      );
    }
    if (format !== "json") {
      return withSessionCookie(jsonError("format must be json or markdown", 400), session.setCookie);
    }
    return withSessionCookie(Response.json(report), session.setCookie);
  } catch (error) {
    return withSessionCookie(failClosedError(error, "incident export failed"), session.setCookie);
  }
}
