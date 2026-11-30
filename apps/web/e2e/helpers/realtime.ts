import { randomBytes } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { Pool } from "pg";
import { demoSignIn } from "../fixtures";
import { SEED_BOARDS, type SeedUserKey } from "../../src/lib/seed-manifest";
import { e2eDatabaseUrls } from "../env";

/** Signs in as a seeded Acme user, opens "Q4 Launch" and waits for the live stream. */
export async function openQ4Board(page: Page, user: SeedUserKey) {
  await demoSignIn(page, user, "acme");
  await page
    .getByRole("link", { name: /Q4 Launch/ })
    .first()
    .click();
  await page.waitForURL(/\/boards\/.+/);
  await expect(page.getByTestId("connection-status")).toHaveText("Live");
  // Tall enough that every card is on screen: pointer drags need real coordinates.
  await page.setViewportSize({ width: 1360, height: 2600 });
}

const created: { title: string; since: number }[] = [];

/** Remembers a title this test creates on the Q4 board, for `removeCreatedTasks`. */
export const trackTitle = (title: string) => created.push({ title, since: Date.now() - 2_000 });

/** A title no other test or run shares, so cards can be found by text on a board other sessions write to. */
export function uniqueTitle(prefix: string): string {
  const title = `${prefix} ${randomBytes(4).toString("hex")}`;
  trackTitle(title);
  return title;
}

/**
 * Deletes the tasks this worker's tests created on "Q4 Launch" (owner role, dedicated e2e database).
 * Every run adds cards to the same seeded board; without this the column outgrows the viewport after
 * about ten repeats and pointer drags can no longer reach their target (found by the 20x soak, H5).
 * Matching on the title and on creation time keeps seeded cards and other workers' cards safe.
 */
export async function removeCreatedTasks(): Promise<void> {
  const mine = created.splice(0);
  if (mine.length === 0) return;
  const board = SEED_BOARDS.find((b) => b.id === "seed-board-acme-q4-launch")!;
  const pool = new Pool({ connectionString: e2eDatabaseUrls().owner, max: 1 });
  try {
    for (const { title, since } of mine) {
      await pool.query(
        "delete from tasks where board_id = $1 and title = $2 and created_at >= $3",
        [board.id, title, new Date(since).toISOString()],
      );
    }
  } finally {
    await pool.end();
  }
}

export const cardByTitle = (page: Page, title: string): Locator =>
  page.getByTestId("task-card").filter({ hasText: title });

export function columnOf(card: Locator): Promise<string | null> {
  return card.locator("xpath=ancestor::section[@data-column-id]").getAttribute("data-column-id");
}

/** The ids of the board's columns, in order. */
export async function columnIds(page: Page): Promise<string[]> {
  const ids = await page
    .getByTestId("board-column")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-column-id") ?? ""));
  expect(ids.length).toBeGreaterThanOrEqual(3);
  return ids;
}

/** Creates a task with the `c` shortcut and waits until the card is confirmed (not pending). */
export async function createTaskWithC(page: Page, title: string) {
  await page.keyboard.press("c");
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  const card = cardByTitle(page, title);
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute("aria-busy", "true");
  return card;
}

/** Pointer-drags a card's handle onto the first card of `columnId` (that column must not be empty). Returns `Date.now()` at the drop. */
export async function dragCardToColumn(page: Page, title: string, columnId: string) {
  const handle = cardByTitle(page, title).getByTestId("drag-handle");
  const target = page.locator(`[data-column-id="${columnId}"] [data-testid="task-card"]`).first();
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  const droppedAt = Date.now();
  await page.mouse.up();
  return droppedAt;
}

/**
 * Pointer drags are timing-sensitive on a board other sessions keep changing (cards shift between the
 * measurement and the drop), so a gesture that did not land is repeated. `landed` throws until the drag
 * has had its visible effect; the card is only dragged again when it has not. Returns the last drop time.
 */
export async function dragCardToColumnUntil(
  page: Page,
  title: string,
  columnId: string,
  landed: () => Promise<void>,
) {
  for (let attempt = 1; ; attempt++) {
    const droppedAt = await dragCardToColumn(page, title, columnId);
    try {
      await landed();
      return droppedAt;
    } catch (error) {
      if (attempt >= 4) throw error;
    }
  }
}

/**
 * Starts waiting (inside `page`) for the card with `title` to appear in `columnId`, using a
 * MutationObserver. Resolves with `Date.now()` at the moment it was seen. Browser and Node share one
 * clock on this machine, so the value compares directly with other pages' `Date.now()`.
 */
export function seenInColumn(
  page: Page,
  title: string,
  columnId: string,
  timeoutMs = 10_000,
): Promise<number> {
  return page.evaluate(
    ({ title, columnId, timeoutMs }) =>
      new Promise<number>((resolve, reject) => {
        const check = () =>
          [
            ...document.querySelectorAll(
              `[data-column-id="${columnId}"] [data-testid="task-card"]`,
            ),
          ].some((c) => c.textContent?.includes(title));
        const done = () => {
          observer.disconnect();
          clearTimeout(timer);
          resolve(Date.now());
        };
        const observer = new MutationObserver(() => check() && done());
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error(`"${title}" not seen in column ${columnId} within ${timeoutMs} ms`));
        }, timeoutMs);
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        if (check()) done();
      }),
    { title, columnId, timeoutMs },
  );
}

/** Records `Date.now()` into `window.__sentAt` whenever the page starts a server action (POST with `Next-Action`). */
export async function trackActionRequests(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (headers.has("next-action"))
        (window as unknown as { __sentAt: number }).__sentAt = Date.now();
      return original(input, init);
    };
  });
}

export const sentAt = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sentAt: number }).__sentAt);
