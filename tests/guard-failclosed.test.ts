import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("guard fail-closed message", () => {
  it("does not return the store host or port through the guard", async () => {
    const text = await new Promise<string>((resolve, reject) => {
      const child = spawn("npx", ["tsx", "tests/helpers/guard-store-down.ts"], {
        env: {
          ...process.env,
          DATABASE_URL: "postgresql://lens:bad@127.0.0.1:1/missing",
          RECEIPT_SIGNING_KEY: "store-down-key",
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        if (code === 0) {
          resolve(output);
        } else {
          reject(new Error(`guard helper exited ${code}`));
        }
      });
    });
    expect(text).toContain("The request failed closed.");
    expect(text).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
  });
});
