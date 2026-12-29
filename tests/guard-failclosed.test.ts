import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("guard fail-closed message", () => {
  it("does not return the store host or port through the guard", async () => {
    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("npx", ["tsx", "tests/helpers/guard-store-down.ts"], {
        env: {
          ...process.env,
          DATABASE_URL: "postgresql://lens:bad@127.0.0.1:1/missing",
          RECEIPT_SIGNING_KEY: "store-down-key",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        if (code === 0) {
          resolve({ stdout, stderr });
        } else {
          reject(new Error(`guard helper exited ${code}`));
        }
      });
    });
    expect(result.stdout).toContain("The request failed closed.");
    expect(result.stdout).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
    expect(result.stderr).not.toMatch(/127\.0\.0\.1/);
    expect(result.stderr).toMatch(/ECONNREFUSED/);
  });
});
