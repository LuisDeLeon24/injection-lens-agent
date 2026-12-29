import { runDemo } from "@/lib/demo-agent";
import { demoRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, failClosedError, jsonError, readJsonBody, rejectUnsafeMutation } from "@/lib/http";
import { clientKey } from "@/lib/rate-limit";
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
  const parsed = demoRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid demo request", 400);
  }
  const session = ensureSession(request);
  try {
    return withSessionCookie(
      Response.json(await runDemo(parsed.data.sampleId, clientKey(request), session.sessionKey)),
      session.setCookie,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Demo failed";
    if (message === "Unknown sample") {
      return withSessionCookie(jsonError(message, 404), session.setCookie);
    }
    return withSessionCookie(failClosedError(error, "demo failed"), session.setCookie);
  }
}
