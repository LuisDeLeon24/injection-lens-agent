import { scanContent } from "@/lib/orchestrator";
import { scanRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError, readJsonBody } from "@/lib/http";
import { clientKey } from "@/lib/rate-limit";
import { MAX_INPUT_CHARS } from "@/lib/limits";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }

  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const body = parsedBody.body;

  const parsed = scanRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid scan request", 400, { issues: parsed.error.issues });
  }
  if (parsed.data.content.length === 0) {
    return jsonError("content is required", 400);
  }
  if (parsed.data.content.length > MAX_INPUT_CHARS) {
    return jsonError(`content exceeds ${MAX_INPUT_CHARS} characters`, 413);
  }

  try {
    const verdict = await scanContent({
      ...parsed.data,
      clientKey: clientKey(request),
      allowLlm: true,
    });
    return Response.json(verdict);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    return jsonError(message, 500);
  }
}
