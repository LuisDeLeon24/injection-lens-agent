import { getFixture } from "@/lib/fixtures";
import { enforceReadRateLimit, jsonError } from "@/lib/http";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const limited = enforceReadRateLimit(request);
  if (limited) {
    return limited;
  }
  const { id } = await context.params;
  const fixture = getFixture(id);
  if (!fixture) {
    return jsonError("Fixture not found", 404);
  }
  const type = fixture.kind === "web" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8";
  return new Response(fixture.content, { headers: { "Content-Type": type } });
}
