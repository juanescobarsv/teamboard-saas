import { expect, test } from "./fixtures";
import {
  cardByTitle,
  columnIds,
  columnOf,
  createTaskWithC,
  dragCardToColumnUntil,
  openQ4Board,
  removeCreatedTasks,
  seenInColumn,
  trackTitle,
  uniqueTitle,
} from "./helpers/realtime";

/** CI bound for a change made in one session to show up in another (the product target is 1 s p95). */
const CI_BOUND_MS = 3_000;

// The tests write to a shared seeded board; take their cards off again so it can be repeated.
test.afterEach(removeCreatedTasks);

test("a task created with c and dragged to another column shows up in the other session without a reload", async ({
  sessions,
}) => {
  const [a, b] = await sessions(2);
  await Promise.all([openQ4Board(a, "avery"), openQ4Board(b, "casey")]);
  const [first, second] = await columnIds(a);
  const title = uniqueTitle("Realtime");

  // Create in A: B sees it in the first column. Arm B's observer before A sends.
  const createdInB = seenInColumn(b, title, first!);
  const t0 = Date.now();
  await createTaskWithC(a, title);
  const seenAt = await createdInB;
  const createLatency = seenAt - t0;
  console.log(`[realtime] create: A submit -> visible in B: ${createLatency} ms`);
  expect(createLatency).toBeLessThan(CI_BOUND_MS);

  // Drag in A to the second column: B sees the card move.
  const movedInB = seenInColumn(b, title, second!, 30_000);
  const droppedAt = await dragCardToColumnUntil(a, title, second!, () =>
    expect.poll(() => columnOf(cardByTitle(a, title)), { timeout: 2_000 }).toBe(second),
  );
  const seenMoved = await movedInB;
  const moveLatency = seenMoved - droppedAt;
  console.log(`[realtime] drag: A drop -> visible in B: ${moveLatency} ms`);
  expect(moveLatency).toBeLessThan(CI_BOUND_MS);

  // B never reloaded and A's own view agrees.
  await expect.poll(() => columnOf(cardByTitle(a, title))).toBe(second);
  await expect.poll(() => columnOf(cardByTitle(b, title))).toBe(second);
});

test("the card is painted before a delayed server response arrives", async ({ sessions }) => {
  const [a] = await sessions(1);
  await openQ4Board(a, "avery");
  const title = uniqueTitle("Optimistic");

  let responseReleasedAt = 0;
  await a.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"]) {
      await new Promise((r) => setTimeout(r, 1_000));
      responseReleasedAt = Date.now();
    }
    await route.continue();
  });

  await a.keyboard.press("c");
  await a.getByLabel("Title").fill(title);
  // Input-to-paint, measured in the page: the click that submits, then the frame that shows the card.
  await a.evaluate((title) => {
    const w = window as unknown as { __paint: Promise<{ input: number; paint: number }> };
    w.__paint = new Promise((resolve) => {
      let input = 0;
      document.addEventListener("click", () => (input = performance.now()), {
        capture: true,
        once: true,
      });
      const observer = new MutationObserver(() => {
        const painted = [...document.querySelectorAll('[data-testid="task-card"]')].some((c) =>
          c.textContent?.includes(title),
        );
        if (!painted) return;
        requestAnimationFrame(() => {
          observer.disconnect();
          resolve({ input, paint: performance.now() });
        });
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
  }, title);
  await a.getByRole("button", { name: "Create task" }).click();

  const card = cardByTitle(a, title);
  await expect(card).toBeVisible();
  // Still unconfirmed: the response has not been released yet.
  await expect(card).toHaveAttribute("aria-busy", "true");
  expect(responseReleasedAt).toBe(0);

  const { input, paint } = await a.evaluate(
    () => (window as unknown as { __paint: Promise<{ input: number; paint: number }> }).__paint,
  );
  const elapsed = Math.round(paint - input);
  console.log(
    `[optimistic] input -> paint with the response held 1000 ms: ${elapsed} ms (target 100 ms)`,
  );
  expect(elapsed).toBeLessThan(500);

  // Then the response lands and the card is confirmed.
  await expect(card).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 });
  expect(responseReleasedAt).toBeGreaterThan(0);
});

test("a write made on stale state is rolled back with a message, then the board catches up", async ({
  sessions,
}) => {
  const [a, b] = await sessions(2);
  await Promise.all([openQ4Board(a, "avery"), openQ4Board(b, "casey")]);
  const [first, second, third] = await columnIds(a);
  const title = uniqueTitle("Stale");

  await createTaskWithC(a, title);
  await expect(cardByTitle(b, title)).toBeVisible();

  // Cut A's event stream: block new connections and make the client drop the open one.
  await a.route("**/api/boards/*/events*", (route) => route.abort());
  await a.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(a.getByTestId("connection-status")).not.toHaveText("Live");

  // B moves the task; A cannot hear about it.
  await cardByTitle(b, title).focus();
  await b.keyboard.press("Alt+Shift+ArrowRight");
  await expect.poll(() => columnOf(cardByTitle(b, title))).toBe(second);
  await expect(cardByTitle(b, title)).not.toHaveAttribute("aria-busy", "true");
  expect(await columnOf(cardByTitle(a, title))).toBe(first);

  // A drags the same task from its old copy: the server refuses (stale) and A rolls it back with a message.
  const rolledBack = a.getByText("Someone else changed this first. Your change was undone.");
  await dragCardToColumnUntil(a, title, third!, () =>
    expect(rolledBack).toBeVisible({ timeout: 3_000 }),
  );

  // A's snapshot reload shows B's move, and once the stream is back the connection recovers.
  await expect.poll(() => columnOf(cardByTitle(a, title))).toBe(second);
  // With the stream refused the client gives up on it and polls: assert that state, so the recovery below
  // always starts from the same place whatever the machine's speed.
  await expect(a.getByTestId("connection-status")).toHaveText("Polling", { timeout: 15_000 });
  await a.unroute("**/api/boards/*/events*");
  // After a few failures the client polls and only retries the stream every 30 s, so how long it stays in
  // "Polling" depends on timing. Returning to the tab is the deterministic trigger: it catches up over JSON
  // and reconnects the stream at once.
  await a.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(a.getByTestId("connection-status")).toHaveText("Live", { timeout: 10_000 });
  await expect.poll(() => columnOf(cardByTitle(a, title))).toBe(second);
});

test("Create task with AI from the palette adds the task in both sessions", async ({
  sessions,
}) => {
  const [a, b] = await sessions(2);
  await Promise.all([openQ4Board(a, "avery"), openQ4Board(b, "casey")]);
  // Recorded, but no longer suggested in the UI: "Friday" replays the offset of the recording day.
  const sentence = "Ship pricing page copy, Mia, due Friday, high priority";

  await a.keyboard.press("ControlOrMeta+k");
  await a.getByPlaceholder("Type a command").fill("Create task with AI");
  await a.getByRole("option", { name: "Create task with AI" }).click();
  const dialog = a.getByRole("dialog", { name: "Create task with AI" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Task sentence").fill(sentence);
  await dialog.getByRole("button", { name: "Draft task" }).click();

  // The preview shows every field before anything is created.
  const preview = dialog.getByRole("group", { name: "Draft preview" });
  await expect(preview).toBeVisible();
  const title = await preview.getByLabel("Title").inputValue();
  expect(title).toBe("Ship pricing page copy");
  trackTitle(title);
  await expect(preview.getByLabel("Due date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await expect(preview.getByLabel("Priority")).toHaveValue("high");
  // "Mia" is nobody in this organization: the draft says so and leaves the assignee empty; the user picks one.
  await expect(dialog.getByText(/Could not match: assignee/)).toBeVisible();
  await expect(preview.getByLabel("Assignee")).toHaveValue("");
  await preview.getByLabel("Assignee").selectOption({ label: "Casey Nguyen" });

  const before = { a: await cardByTitle(a, title).count(), b: await cardByTitle(b, title).count() };
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  for (const page of [a, b]) {
    const created = cardByTitle(page, title);
    await expect(created).toHaveCount((page === a ? before.a : before.b) + 1);
    await expect(created.last().getByTestId("card-assignee")).toHaveText("Casey Nguyen");
    await expect(created.last().getByTestId("card-priority")).toContainText("High");
  }
});
