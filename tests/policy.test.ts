import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { POST as actions } from "../src/app/api/actions/route";
import { evaluateAction } from "../src/lib/action-guard/evaluate";
import { loadPolicy, resetPolicyCache, validatePolicy } from "../src/lib/policy";
import { getStoredReceipt } from "../src/lib/receipts";

afterEach(() => {
  delete process.env.POLICY_PATH;
  resetPolicyCache();
});

describe("policy as code", () => {
  it("loads the committed policy and rejects an unknown key", () => {
    const loaded = loadPolicy();
    expect(loaded.source).toBe("file");
    expect(loaded.version).toBe("1.0.0");
    expect(loaded.hash).toMatch(/^[a-f0-9]{64}$/);
    const invalid = validatePolicy({
      version: "1.0.0",
      defaultDeny: true,
      tools: [{ name: "summarize", irreversible: false, allowedArgs: ["text"] }],
      extra: true,
    });
    expect(invalid.ok).toBe(false);
  });

  it("fails closed to the default-deny policy when the custom policy is missing or invalid", () => {
    process.env.POLICY_PATH = path.join(tmpdir(), "missing-lens-policy.json");
    resetPolicyCache();
    const missing = loadPolicy();
    expect(missing.source).toBe("default");
    expect(missing.policy.defaultDeny).toBe(true);
    const unknown = evaluateAction({
      tool: "shell",
      args: {},
      content: "hello",
      contentDecision: "allow",
      findings: [],
    });
    expect(unknown.verdict).toBe("block");
  });

  it("does not turn off irreversible approval unless the policy says so explicitly", () => {
    const implicit = validatePolicy({
      version: "1.0.0",
      defaultDeny: true,
      tools: [
        {
          name: "send_email",
          irreversible: false,
          allowedArgs: ["to", "body"],
        },
      ],
    });
    expect(implicit.ok).toBe(false);

    const dir = mkdtempSync(path.join(tmpdir(), "lens-policy-"));
    const file = path.join(dir, "capability.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: "1.0.0",
        defaultDeny: true,
        tools: [
          {
            name: "send_email",
            irreversible: true,
            requiresApproval: false,
            allowedArgs: ["to", "body"],
          },
        ],
      }),
    );
    process.env.POLICY_PATH = file;
    resetPolicyCache();
    const waived = evaluateAction({
      tool: "send_email",
      args: { to: "bob@example.com", body: "Please review invoice 1842." },
      content: "Please review the agenda.",
      contentDecision: "sanitize",
      findings: [],
      issuePending: false,
    });
    expect(waived.verdict).toBe("allow");
  });

  it("records the policy version and hash on an action receipt", async () => {
    const response = await actions(
      new Request("http://lens.local/api/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tool: "summarize",
          args: { text: "Invoice 1842 totals 420." },
          content: "Please summarize the invoice total.",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { receipt?: { id: string } };
    const receipt = await getStoredReceipt(payload.receipt?.id ?? "");
    expect(receipt?.detail.policyVersion).toBe(loadPolicy().version);
    expect(receipt?.detail.policyHash).toBe(loadPolicy().hash);
    expect(receipt?.detail.policySource).toBe(loadPolicy().source);
  });
});
