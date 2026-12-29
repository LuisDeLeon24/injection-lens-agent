import { afterEach, describe, expect, it } from "vitest";
import { GET as ctfGet } from "../src/app/api/ctf/route";
import { GET as dashboardGet } from "../src/app/api/dashboard/route";
import { GET as documentsGet } from "../src/app/api/documents/route";
import { GET as fixtureGet } from "../src/app/api/fixtures/[id]/route";
import { GET as healthGet } from "../src/app/api/health/route";
import { GET as incidentGet } from "../src/app/api/incidents/[id]/route";
import { GET as receiptGet } from "../src/app/api/receipts/[id]/route";
import { GET as verifyGet } from "../src/app/api/receipts/verify/route";
import { GET as samplesGet } from "../src/app/api/samples/route";
import { GET as traceGet } from "../src/app/api/traces/[id]/route";
import { RATE_LIMIT_MAX } from "../src/lib/limits";
import { resetRateLimit } from "../src/lib/rate-limit";

afterEach(() => {
  resetRateLimit();
});

async function exhaustLimit(): Promise<void> {
  for (let index = 0; index < RATE_LIMIT_MAX; index += 1) {
    const response = await dashboardGet(new Request("http://lens.local/api/dashboard"));
    expect(response.status).toBe(200);
  }
}

describe("GET rate limit", () => {
  it("limits the public GET handlers and leaves health unlimited", async () => {
    resetRateLimit();
    await exhaustLimit();

    const limited = [
      await documentsGet(new Request("http://lens.local/api/documents")),
      await fixtureGet(new Request("http://lens.local/api/fixtures/hidden-css-page"), {
        params: Promise.resolve({ id: "hidden-css-page" }),
      }),
      await incidentGet(new Request("http://lens.local/api/incidents/missing"), {
        params: Promise.resolve({ id: "missing" }),
      }),
      await receiptGet(new Request("http://lens.local/api/receipts/missing"), {
        params: Promise.resolve({ id: "missing" }),
      }),
      await verifyGet(new Request("http://lens.local/api/receipts/verify")),
      await traceGet(new Request("http://lens.local/api/traces/missing"), {
        params: Promise.resolve({ id: "missing" }),
      }),
    ];
    for (const response of limited) {
      expect(response.status).toBe(429);
    }

    expect((await samplesGet()).status).toBe(200);
    expect((await ctfGet(new Request("http://lens.local/api/ctf"))).status).toBe(200);
    expect((await healthGet()).status).not.toBe(429);
  });
});
