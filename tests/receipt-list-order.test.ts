import { describe, expect, it } from "vitest";
import { buildDashboard } from "../src/lib/dashboard";
import { listReceipts, recordReceipt, resetReceiptChain } from "../src/lib/receipts";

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

  it("keeps the later receipt first when two held tools share a timestamp", async () => {
    resetReceiptChain();
    await recordReceipt({
      kind: "action",
      subjectId: "send_email",
      decision: "require_approval",
      detail: { n: 1 },
      sessionKey: "tie-session",
    });
    await recordReceipt({
      kind: "action",
      subjectId: "http_post",
      decision: "require_approval",
      detail: { n: 2 },
      sessionKey: "tie-session",
    });
    const tiedAt = "2026-12-29T14:38:45.000Z";
    for (const receipt of listReceipts()) {
      receipt.createdAt = tiedAt;
    }
    const dashboard = await buildDashboard("tie-session");
    expect(dashboard.session.heldTools.map((item) => item.tool)).toEqual(["http_post", "send_email"]);
    expect(dashboard.session.heldTools.map((item) => item.createdAt)).toEqual([tiedAt, tiedAt]);
  });
});
