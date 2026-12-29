import { getTrace } from "@/lib/store";
import { jsonError } from "@/lib/http";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  if (!id) {
    return jsonError("Trace id is required", 400);
  }
  const trace = await getTrace(id);
  if (!trace) {
    return jsonError("Trace not found", 404);
  }
  return Response.json(trace);
}
