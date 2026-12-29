import { enforceRateLimit } from "@/lib/http";
import { handleChatCompletions } from "@/lib/proxy";
import { clientKey } from "@/lib/rate-limit";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  const result = await handleChatCompletions(request, clientKey(request));
  return Response.json(result.body, { status: result.status });
}
