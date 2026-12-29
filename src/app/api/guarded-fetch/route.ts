import { scanContent } from "@/lib/orchestrator";
import { guardedFetchSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError } from "@/lib/http";
import { safeFetchText } from "@/lib/ssrf";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be JSON", 400);
  }

  const parsed = guardedFetchSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid guarded fetch request", 400, { issues: parsed.error.issues });
  }

  try {
    const fetched = await safeFetchText(parsed.data.url, request.url);
    const verdict = await scanContent({
      content: fetched.text,
      source: parsed.data.source ?? fetched.url,
    });
    return Response.json({
      fetchedUrl: fetched.url,
      contentType: fetched.contentType,
      verdict,
      toolResult:
        verdict.decision === "block"
          ? { allowed: false, content: null, reason: verdict.sanitizer.rationale }
          : { allowed: true, content: verdict.safeText, reason: verdict.sanitizer.rationale },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Guarded fetch failed";
    const status = /blocked|invalid|Only http|credentials|Private|Too many|exceeds/i.test(message) ? 400 : 502;
    return jsonError(message, status);
  }
}
