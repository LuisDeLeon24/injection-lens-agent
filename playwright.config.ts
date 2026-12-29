import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:3000",
    video: "on",
    screenshot: "on",
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
  expect: {
    timeout: 30_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run start",
    url: "http://127.0.0.1:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      ...process.env,
      // Local e2e shares one process. VERCEL makes the existing client-key logic
      // read x-vercel-forwarded-for, so each test can use its own bucket.
      VERCEL: "1",
      RECEIPT_SIGNING_KEY: process.env.RECEIPT_SIGNING_KEY || "e2e-receipt-signing-key",
    },
  },
});
