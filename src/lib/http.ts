import { checkRateLimit, checkReadRateLimit, clientKey } from "./rate-limit";
import { MAX_REQUEST_BYTES } from "./limits";

export function jsonError(message: string, status: number, extra?: Record<string, unknown>): Response {
  return Response.json({ error: message, ...extra }, { status });
}

export const FAIL_CLOSED_MESSAGE = "The request failed closed.";

export function failClosedError(error: unknown, label: string): Response {
  console.error(label, error);
  return jsonError(FAIL_CLOSED_MESSAGE, 500);
}

function limitedResponse(result: { ok: true } | { ok: false; retryAfterSec: number }): Response | null {
  if (result.ok) {
    return null;
  }
  return Response.json(
    { error: "Rate limit exceeded", retryAfterSec: result.retryAfterSec },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } },
  );
}

export function enforceRateLimit(request: Request): Response | null {
  return limitedResponse(checkRateLimit(clientKey(request)));
}

export function enforceReadRateLimit(request: Request): Response | null {
  return limitedResponse(checkReadRateLimit(clientKey(request)));
}

export function rejectUnsafeMutation(request: Request): Response | null {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/json")) {
    return jsonError("Content-Type must be application/json", 415);
  }
  const origin = request.headers.get("origin");
  if (origin) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    const proto =
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(request.url).protocol.replace(":", "");
    const expected = host ? `${proto}://${host}` : new URL(request.url).origin;
    if (origin !== expected) {
      return jsonError("Origin is not allowed", 403);
    }
  }
  return null;
}

export async function readJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    return { ok: false, response: jsonError("Request body is too large", 413) };
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_REQUEST_BYTES) {
    return { ok: false, response: jsonError("Request body is too large", 413) };
  }
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonError("Request body must be JSON", 400) };
  }
}
