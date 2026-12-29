import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";

async function waitFor(url: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status === 500) {
        return;
      }
    } catch {
      // The outage server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("outage server did not start");
}

test("loads and reloads the home page during a store outage", async ({ page }) => {
  const child: ChildProcess = spawn("npx", ["next", "start", "--hostname", "127.0.0.1", "--port", "3010"], {
    env: {
      ...process.env,
      VERCEL: "1",
      RECEIPT_SIGNING_KEY: "outage-e2e-key",
      DATABASE_URL: "postgresql://lens:bad@127.0.0.1:1/missing",
    },
    stdio: "ignore",
    detached: true,
  });
  try {
    await waitFor("http://127.0.0.1:3010/");
    await page.clock.install();
    await page.goto("http://127.0.0.1:3010/");
    await expect(page.getByRole("heading", { name: "Injection Lens Agent" })).toBeVisible();
    await expect(page.getByTestId("store-outage")).toContainText("shared store is unavailable");
    await expect(page.getByTestId("judge-status")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Injection Lens Agent" })).toBeVisible();
    await expect(page.getByTestId("store-outage")).toContainText("shared store is unavailable");
    const health = await page.request.get("http://127.0.0.1:3010/api/health");
    expect(health.status()).toBe(503);
    await page.route("**/api/health", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, store: "ok" }),
      });
    });
    await page.clock.fastForward(15_000);
    await expect(page.getByTestId("store-outage")).toHaveCount(0);
  } finally {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  }
});
