import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("store unavailable", () => {
  it("returns a JSON error and does not allow the scan or the action", async () => {
    const result = await new Promise<{
      scanStatus: number;
      scanBody: { error?: string; decision?: string };
      actionStatus: number;
      actionBody: { error?: string; verdict?: string };
      grantStatus: number;
      grantText: string;
    }>((resolve, reject) => {
      const child = spawn("npx", ["tsx", "tests/helpers/store-down.ts"], {
        env: {
          ...process.env,
          DATABASE_URL: "postgresql://lens:bad@127.0.0.1:1/missing",
          VERCEL: "1",
          RECEIPT_SIGNING_KEY: "store-down-key",
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let text = "";
      child.stdout.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        if (code === 0) {
          resolve(JSON.parse(text) as {
            scanStatus: number;
            scanBody: { error?: string; decision?: string };
            actionStatus: number;
            actionBody: { error?: string; verdict?: string };
            grantStatus: number;
            grantText: string;
          });
        } else {
          reject(new Error(`store-down helper exited ${code}`));
        }
      });
    });

    expect(result.scanStatus).toBe(500);
    expect(result.scanBody.error).toBe("The request failed closed.");
    expect(result.scanBody.error).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
    expect(result.scanBody.decision).toBeUndefined();
    expect(result.actionStatus).toBe(500);
    expect(result.actionBody.verdict).not.toBe("allow");
    expect(JSON.stringify(result.actionBody)).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
    expect(result.actionBody.error ?? result.actionBody.verdict).toBeTruthy();
    expect(result.grantStatus).toBe(500);
    expect(result.grantText).toContain("The request failed closed.");
    expect(result.grantText).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
  }, 30_000);
});
