import { describe, expect, it } from "vitest";
import { buildDashboard } from "../src/lib/dashboard";
import { recordReceipt, resetReceiptChain } from "../src/lib/receipts";

describe("receipt list order", () => {
  it("shows the newest held tools first", async () => {
    resetReceiptChain();
    await recordReceipt({
      kind: "action",
      subjectId: "send_email",
      decision: "require_approval",
      detail: { n: 1 },
      sessionKey: "order-session",
    });
    await recordReceipt({
      kind: "action",
      subjectId: "http_post",
      decision: "require_approval",
      detail: { n: 2 },
      sessionKey: "order-session",
    });
    const dashboard = await buildDashboard("order-session");
    expect(dashboard.session.heldTools.map((item) => item.tool)).toEqual(["http_post", "send_email"]);
  });
});
