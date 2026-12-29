import { runRedTeamAsync } from "@/lib/redteam/run";
import { enforceRateLimit, jsonError } from "@/lib/http";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  try {
    return Response.json(await runRedTeamAsync());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Red team run failed";
    return jsonError(message, 500);
  }
}
