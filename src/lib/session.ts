import { createHash, randomUUID } from "node:crypto";

export const SESSION_COOKIE = "lens_session";

export function hashSession(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex").slice(0, 32);
}

export function readSessionId(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const parts = cookie.split(";").map((part) => part.trim());
  for (const part of parts) {
    if (part.startsWith(`${SESSION_COOKIE}=`)) {
      try {
        const value = decodeURIComponent(part.slice(SESSION_COOKIE.length + 1)).trim();
        return value === "" ? null : value;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function cookieSecure(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded === "https") {
    return true;
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function ensureSession(request: Request): { sessionId: string; sessionKey: string; setCookie: string | null } {
  const existing = readSessionId(request);
  const sessionId = existing ?? randomUUID();
  const secure = cookieSecure(request) ? "; Secure" : "";
  return {
    sessionId,
    sessionKey: hashSession(sessionId),
    setCookie: existing
      ? null
      : `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  };
}

export function withSessionCookie(response: Response, setCookie: string | null): Response {
  if (!setCookie) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", setCookie);
  return new Response(response.body, { status: response.status, headers });
}
