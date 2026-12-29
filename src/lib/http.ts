import { checkRateLimit, clientKey } from "./rate-limit";

export function jsonError(message: string, status: number, extra?: Record<string, unknown>): Response {
  return Response.json({ error: message, ...extra }, { status });
}

export function enforceRateLimit(request: Request): Response | null {
  const result = checkRateLimit(clientKey(request));
  if (result.ok) {
    return null;
  }
  return Response.json(
    { error: "Rate limit exceeded", retryAfterSec: result.retryAfterSec },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } },
  );
}
