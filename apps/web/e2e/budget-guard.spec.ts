import { CURATED_SENTENCES } from "../src/server/ai/nl-create";
import { SEED_BOARDS } from "../src/lib/seed-manifest";
import { demoSignIn, expect, test } from "./fixtures";
import { createTaskWithC, uniqueTitle } from "./helpers/realtime";

/**
 * H4: the budget guard surfaces. The deployed provider is `replay`, so the daily guard (live
 * providers only) and a spent monthly quota are simulated at the HTTP boundary with the exact error
 * shapes the route returns; the messages, the unaffected manual path and the replay path are real.
 */
const BOARD = SEED_BOARDS.find((b) => b.id === "seed-board-acme-q4-launch")!;

const STATES = [
  {
    name: "monthly quota exhausted",
    status: 403,
    error: { code: "limit_reached", message: "AI actions limit reached" },
    failure: "limit_reached",
    replayStillWorks: false, // replay consumes monthly quota (ADR-037)
    title: "Monthly AI limit reached",
  },
  {
    name: "daily guard exhausted",
    status: 503,
    error: { code: "unavailable", message: "daily live AI call limit reached (app: 200)" },
    failure: "daily_guard",
    replayStillWorks: true,
    title: "Daily AI limit reached",
  },
] as const;

for (const state of STATES) {
  test(`${state.name}: message shown, manual creation still works`, async ({ page }) => {
    await demoSignIn(page, "avery", "acme");
    await page.route("**/api/ai/summary", (route) =>
      route.fulfill({ status: state.status, json: { ok: false, error: state.error } }),
    );
    await page.goto(`/boards/${BOARD.id}/summary`);
    await page.getByRole("button", { name: "Generate summary" }).click();
    const notice = page.getByRole("alert").filter({ hasText: state.title });
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("data-failure", state.failure);
    await expect(page.getByRole("button", { name: "Regenerate" })).toBeEnabled();

    // Manual creation does not touch the AI budget.
    await page.goto(`/boards/${BOARD.id}`);
    await expect(page.getByTestId("task-card").first()).toBeVisible();
    await expect(page.getByTestId("connection-status")).toHaveText("Live");
    await createTaskWithC(page, uniqueTitle("Manual after guard"));
    if (!state.replayStillWorks) return;

    // Daily guard only: replay is real (no live call), a curated sentence drafts a task.
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByPlaceholder("Type a command").fill("Create task with AI");
    await page.getByRole("option", { name: "Create task with AI" }).click();
    const dialog = page.getByRole("dialog", { name: "Create task with AI" });
    await dialog.getByLabel("Task sentence").fill(CURATED_SENTENCES[0]!);
    await dialog.getByRole("button", { name: "Draft task" }).click();
    await expect(dialog.getByRole("group", { name: "Draft preview" })).toBeVisible();
  });
}
