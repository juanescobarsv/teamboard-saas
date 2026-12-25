import path from "node:path";
import { expect, test, demoSignIn } from "./fixtures";

async function openBoard(page: import("@playwright/test").Page, user: "avery" | "kai") {
  await demoSignIn(page, user, "acme");
  await page
    .getByRole("link", { name: /Q4 Launch/ })
    .first()
    .click();
  await page.waitForURL(/\/boards\/.+/);
  await expect(page.getByTestId("connection-status")).toHaveText("Live");
}

test("create with c, edit, and move a task by keyboard and by pointer", async ({ page }) => {
  await openBoard(page, "avery");
  // Tall enough that every card is on screen: pointer drags need real coordinates.
  await page.setViewportSize({ width: 1360, height: 2600 });
  const title = `E2E task ${Date.now()}`;

  await page.keyboard.press("c");
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  const card = page.getByTestId("task-card").filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute("aria-busy", "true");

  // Edit with Enter.
  await card.focus();
  await page.keyboard.press("Enter");
  await page.getByLabel("Title").fill(`${title} edited`);
  await page.getByRole("button", { name: "Save changes" }).click();
  const edited = page.getByTestId("task-card").filter({ hasText: `${title} edited` });
  await expect(edited).toBeVisible();

  // Keyboard move to the next column.
  const columnOf = (c: import("@playwright/test").Locator) =>
    c.locator("xpath=ancestor::section[@data-column-id]").getAttribute("data-column-id");
  const before = await columnOf(edited);
  await edited.focus();
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await expect
    .poll(() => columnOf(page.getByTestId("task-card").filter({ hasText: `${title} edited` })))
    .not.toBe(before);

  // Pointer drag back to the first column.
  await expect(edited).not.toHaveAttribute("aria-busy", "true");
  const handle = page
    .getByTestId("task-card")
    .filter({ hasText: `${title} edited` })
    .getByTestId("drag-handle");
  const target = page.locator(`[data-column-id="${before}"] [data-testid="task-card"]`).first();
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => columnOf(page.getByTestId("task-card").filter({ hasText: `${title} edited` })))
    .toBe(before);

  // Survives a reload: the writes were persisted.
  await page.reload();
  await expect(page.getByTestId("connection-status")).toHaveText("Live");
  await expect(page.getByTestId("task-card").filter({ hasText: `${title} edited` })).toBeVisible();
});

test("a viewer sees no New task button, no handles, and c explains why", async ({ page }) => {
  await openBoard(page, "kai");
  await expect(page.getByRole("button", { name: /New task/ })).toHaveCount(0);
  await expect(page.getByTestId("drag-handle")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(page.getByText("Viewers cannot create tasks")).toBeVisible();
});

test("screenshots of the task dialog (CAPTURE_SCREENSHOTS=1)", async ({ page }) => {
  test.skip(!process.env.CAPTURE_SCREENSHOTS, "only when capturing");
  await openBoard(page, "avery");
  const url = page.url();
  for (const scheme of ["light", "dark"] as const) {
    for (const [label, width, height] of [
      ["390", 390, 844],
      ["1360", 1360, 900],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await page.goto(url);
      await expect(page.getByTestId("connection-status")).toHaveText("Live");
      await page.getByTestId("task-card").first().click();
      await expect(page.getByRole("dialog", { name: "Edit task" })).toBeVisible();
      await page.screenshot({
        path: path.resolve(
          __dirname,
          `../../../docs/screenshots/task-dialog-${scheme}-${label}.png`,
        ),
      });
    }
  }
});
