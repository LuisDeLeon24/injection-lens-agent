import { runDemo } from "@/lib/demo-agent";
import { demoRequestSchema } from "@/lib/schemas";
import { enforceRateLimit, jsonError } from "@/lib/http";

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
  const parsed = demoRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid demo request", 400);
  }
  try {
    return Response.json(await runDemo(parsed.data.sampleId));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Demo failed";
    return jsonError(message, message === "Unknown sample" ? 404 : 500);
  }
}
