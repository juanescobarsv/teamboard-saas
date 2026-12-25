import path from "node:path";
import { expect, test, demoSignIn } from "./fixtures";

const SHOTS = path.resolve(__dirname, "../../../docs/screenshots");

test("board page renders columns, cards, status and activity; foreign ids 404", async ({
  page,
}) => {
  await demoSignIn(page, "avery", "acme");
  await page
    .getByRole("link", { name: /Q4 Launch/ })
    .first()
    .click();
  await page.waitForURL(/\/boards\/.+/);
  await expect(page.getByTestId("board-column")).toHaveCount(4);
  await expect(page.getByTestId("task-card").first()).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveText("Live");
  await expect(page.getByLabel("Board activity")).toBeVisible();

  if (process.env.CAPTURE_SCREENSHOTS) {
    const url = page.url();
    for (const scheme of ["light", "dark"] as const) {
      for (const [label, width, height] of [
        ["390", 390, 844],
        ["1360", 1360, 900],
      ] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await page.goto(url);
        await expect(page.getByTestId("task-card").first()).toBeVisible();
        await expect(page.getByTestId("connection-status")).toHaveText("Live");
        await page.screenshot({
          path: path.join(SHOTS, `board-${scheme}-${label}.png`),
          fullPage: false,
        });
      }
    }
  }

  // The loading boundary streams first, so the status is already 200; the 404 page replaces the content.
  await page.goto("/boards/does-not-exist");
  await expect(page.getByText(/could not be found|404/i).first()).toBeVisible();
  await expect(page.getByTestId("board-column")).toHaveCount(0);
});
