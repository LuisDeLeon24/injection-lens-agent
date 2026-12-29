import { FIXTURES } from "@/lib/fixtures";

export async function GET(): Promise<Response> {
  return Response.json({
    samples: FIXTURES.map(({ id, title, kind, summary, attack, content }) => ({
      id,
      title,
      kind,
      summary,
      attack,
      content,
    })),
  });
}
