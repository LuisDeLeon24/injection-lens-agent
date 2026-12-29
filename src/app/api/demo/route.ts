import { runDemo } from "@/lib/demo-agent";
import { demoRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError, readJsonBody } from "@/lib/http";
import { clientKey } from "@/lib/rate-limit";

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
  const parsed = demoRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid demo request", 400);
  }
  try {
    return Response.json(await runDemo(parsed.data.sampleId, clientKey(request)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Demo failed";
    return jsonError(message, message === "Unknown sample" ? 404 : 500);
  }
}
