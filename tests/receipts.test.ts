import { describe, expect, it } from "vitest";
import { appendReceipt, currentReceiptHead, resetReceiptChain, verifyReceipt, verifyReceiptChain } from "../src/lib/receipts";

describe("hash-chained receipts", () => {
  it("signs a chain and detects tampering", () => {
    resetReceiptChain();
    const first = appendReceipt({
      kind: "scan",
      subjectId: "trace-1",
      decision: "block",
      detail: { riskScore: 90 },
    });
    const second = appendReceipt({
      kind: "action",
      subjectId: "action-1",
      decision: "require_approval",
      detail: { tool: "send_email" },
    });

    expect(first.prevHash).toBe("genesis");
    expect(second.prevHash).toBe(first.hash);
    expect(verifyReceiptChain([first, second], currentReceiptHead()).ok).toBe(true);

    const tampered = { ...second, decision: "allow" };
    expect(verifyReceiptChain([first, tampered], currentReceiptHead()).ok).toBe(false);

    const reordered = {
      signature: first.signature,
      hash: first.hash,
      detail: first.detail,
      decision: first.decision,
      subjectId: first.subjectId,
      kind: first.kind,
      prevHash: first.prevHash,
      createdAt: first.createdAt,
      id: first.id,
    };
    expect(verifyReceipt(reordered).ok).toBe(true);
    expect(verifyReceiptChain([reordered], currentReceiptHead()).ok).toBe(false);
  });
});
