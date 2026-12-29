import { enforceRateLimit, rejectUnsafeMutation } from "@/lib/http";
import { handleChatCompletions } from "@/lib/proxy";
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
  const session = ensureSession(request);
  const result = await handleChatCompletions(request, clientKey(request), session.sessionKey);
  return withSessionCookie(Response.json(result.body, { status: result.status }), session.setCookie);
}
