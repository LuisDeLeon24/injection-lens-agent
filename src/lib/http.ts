import { checkRateLimit, clientKey } from "./rate-limit";
import { MAX_REQUEST_BYTES } from "./limits";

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

export async function readJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    return { ok: false, response: jsonError("Request body is too large", 413) };
  }
  const text = await request.text();
  if (text.length > MAX_REQUEST_BYTES) {
    return { ok: false, response: jsonError("Request body is too large", 413) };
  }
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonError("Request body must be JSON", 400) };
  }
}
