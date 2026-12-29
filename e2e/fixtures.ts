import { test as base, expect } from "@playwright/test";

export const test = base.extend({
  page: async ({ page, context }, runTest, testInfo) => {
    const clientKey = `e2e-${testInfo.testId}-${testInfo.retry}`;
    await context.setExtraHTTPHeaders({ "x-vercel-forwarded-for": clientKey });
    await runTest(page);
  },
});

export { expect };
