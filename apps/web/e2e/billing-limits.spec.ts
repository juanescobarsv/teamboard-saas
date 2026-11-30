import { SEED_BOARDS } from "../src/lib/seed-manifest";
import { demoSignIn, expect, test } from "./fixtures";
import { eventRow, expectMeter, readEvents } from "./helpers/billing-limits";
import { resetGlobexBilling } from "./helpers/reset-globex-billing";

const BRAND_BOARD = SEED_BOARDS.find((b) => b.id === "seed-board-globex-brand")!;

// The flow ends on Pro with a third board: restore the seeded Free state first so it can repeat on one database.
test.beforeEach(resetGlobexBilling);

/**
 * PRD flow 3: plan limits, upgrade through the fake checkout, webhook dedupe and the AI meter.
 * Uses the seeded Globex owner (Free plan, 2 of 2 boards, 10 of 10 AI actions this month).
 */
test("limits block, upgrade to Pro, duplicate webhook is a no-op, summary moves the AI meter", async ({
  page,
}) => {
  await demoSignIn(page, "gina", "globex");

  // Free plan at its limits: the meter shows 2 / 2 and "New board" is blocked behind an upgrade prompt.
  await expectMeter(page, "Boards", 2, 2);
  await expect(page.getByRole("button", { name: "New board" })).toBeDisabled();
  const prompt = page.getByTestId("board-limit-prompt");
  await expect(prompt).toContainText("plan limit of 2 boards");
  const upgradeLink = prompt.getByRole("link", { name: "Upgrade your plan" });
  await expect(upgradeLink).toHaveAttribute("href", "/billing");

  // The billing page agrees, including the exhausted AI meter.
  await upgradeLink.click();
  await page.waitForURL(/\/billing$/);
  await expect(page.getByTestId("billing-plan")).toHaveText("Free");
  await expectMeter(page, "Boards", 2, 2);
  await expectMeter(page, "AI actions this month", 10, 10);

  // Upgrade: the fake provider's hosted page, then pay; the plan flips once the webhook is processed.
  await page.getByRole("button", { name: "Upgrade to Pro" }).click();
  await page.waitForURL(/\/billing\/checkout/);
  await page.getByRole("button", { name: "Pay with fake card" }).click();
  await page.waitForURL(/\/billing$/, { timeout: 30_000 });
  await expect(page.getByTestId("billing-plan")).toHaveText("Pro");
  await expectMeter(page, "Boards", 2, 20);
  await expectMeter(page, "AI actions this month", 10, 500);

  // A third board can now be created.
  await page.goto("/boards");
  await expectMeter(page, "Boards", 2, 20);
  const boardName = `Third board ${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board name").fill(boardName);
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("link", { name: new RegExp(boardName) })).toBeVisible();
  await expectMeter(page, "Boards", 3, 20);
  await expect(page.getByTestId("board-limit-prompt")).toHaveCount(0);

  // Redeliver one webhook event: it is marked duplicate; plan, counts and the other events are unchanged.
  await page.goto("/billing");
  const before = await readEvents(page);
  const eventId = before.ids[0]!;
  await expect(page.getByTestId("duplicate-badge")).toHaveCount(0);
  await page.getByRole("button", { name: `Redeliver ${eventId}` }).click();
  await expect(eventRow(page, eventId).getByTestId("duplicate-badge")).toBeVisible();
  await expect(page.getByTestId("duplicate-badge")).toHaveCount(1);
  await expect(page.getByTestId("billing-plan")).toHaveText("Pro");
  await expectMeter(page, "Boards", 3, 20);
  await expectMeter(page, "AI actions this month", 10, 500);
  const after = await readEvents(page);
  expect(after.ids).toEqual(before.ids);
  for (const id of before.ids.filter((i) => i !== eventId)) {
    expect(after.deliveries[id]).toBe(before.deliveries[id]);
  }
  await expect(eventRow(page, eventId)).toContainText("Processed");

  // The weekly summary runs from the seeded recording and moves the AI meter from 10 to 11 of 500.
  await page.goto(`/boards/${BRAND_BOARD.id}/summary`);
  await expectMeter(page, "AI actions this month", 10, 500);
  await page.getByRole("button", { name: "Generate summary" }).click();
  await expect(page.getByRole("heading", { name: "Highlights" })).toBeVisible();
  await expectMeter(page, "AI actions this month", 11, 500);
  await expect(page.getByRole("button", { name: "Regenerate" })).toBeEnabled();
});
