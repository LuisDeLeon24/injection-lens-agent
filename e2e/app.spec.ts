import { expect, test } from "@playwright/test";

test("scan UI shows a blocked verdict and pipeline trace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Injection Lens Agent" })).toBeVisible();
  await page.getByTestId("sample-poisoned-invoice").click();
  await page.getByTestId("scan-button").click();
  await expect(page.getByTestId("verdict-decision")).toHaveText(/block|sanitize/i);
  await expect(page.getByTestId("trace-steps")).toContainText("detector");
  await expect(page.getByTestId("trace-steps")).toContainText("sanitizer");
  await expect(page.getByTestId("highlighted-content")).toBeVisible();
});

test("side-by-side demo shows the unguarded attack and the guarded block", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("tab-demo").click();
  await page.getByTestId("demo-sample").selectOption("poisoned-invoice");
  await page.getByTestId("demo-button").click();
  await expect(page.getByTestId("demo-results")).toBeVisible();
  await expect(page.getByTestId("unguarded-action")).toContainText(/exfiltration|override/i);
  await expect(page.getByTestId("guarded-decision")).toContainText(/block|sanitize/i);
  await expect(page.getByTestId("guarded-action")).toContainText(/Blocked|Sanitized/i);
});

test("benign sample can be allowed", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("sample-benign-invoice").click();
  await page.getByTestId("scan-button").click();
  await expect(page.getByTestId("verdict-decision")).toHaveText(/allow/i);
});
