import { demoSignIn, expect, test } from "./fixtures";

test("triage: suggestions need approval, approve applies one, evidence is disclosed", async ({
  page,
}) => {
  await demoSignIn(page, "avery", "acme");
  await page
    .getByRole("link", { name: /Platform Reliability/ })
    .first()
    .click();
  await page.waitForURL(/\/boards\/[^/]+$/);
  const boardUrl = page.url();
  await page.goto(`${boardUrl}/triage`);

  await expect(
    page.getByRole("heading", { name: /Backlog triage: Platform Reliability/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Approve suggestion/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Suggest priorities" }).click();
  const approve = page.getByRole("button", { name: /^Approve suggestion for T\d+/ }).first();
  await expect(approve).toBeVisible();

  // Keyboard: the evidence disclosure opens with Enter and lists the recorded tool calls.
  const evidence = page.getByText(/Evidence: tool calls \(\d+\)/);
  await evidence.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("list_backlog_items").first()).toBeVisible();

  const label = (await approve.getAttribute("aria-label"))!;
  await approve.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Applied and recorded in the audit log/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: label, exact: true })).toBeDisabled();

  // The change is in the audit log with its source.
  await page.goto("/audit");
  await expect(page.getByText("Task triage applied").first()).toBeVisible();
});
