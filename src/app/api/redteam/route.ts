import { runRedTeam } from "@/lib/redteam/run";
import { enforceRateLimit, failClosedError } from "@/lib/http";

export const maxDuration = 15;
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const limited = enforceRateLimit(request);
  if (limited) {
    return limited;
  }
  try {
    return Response.json(runRedTeam());
  } catch (error) {
    return failClosedError(error, "red team failed");
  }
}
