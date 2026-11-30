import { summarizeLatencies } from "../src/lib/latency-stats";
import { expect, test } from "./fixtures";
import {
  cardByTitle,
  columnIds,
  createTaskWithC,
  openQ4Board,
  removeCreatedTasks,
  seenInColumn,
  sentAt,
  trackActionRequests,
  uniqueTitle,
} from "./helpers/realtime";

/** PRD target for realtime latency (p95). */
const P95_TARGET_MS = 1_000;
const MUTATIONS = 200;

test.afterEach(removeCreatedTasks);

// Tagged and excluded from the default run (see playwright.config.ts). Run: `pnpm --filter @teamboard/web test:e2e:perf`.
test("@perf p95 of write-to-visible over 200 mutations stays within 1 s", async ({ sessions }) => {
  test.setTimeout(10 * 60_000);
  const [a, b] = await sessions(2);
  await trackActionRequests(a);
  await Promise.all([openQ4Board(a, "avery"), openQ4Board(b, "casey")]);
  const [first, second] = await columnIds(a);
  const title = uniqueTitle("Latency");
  await createTaskWithC(a, title);
  await expect(cardByTitle(b, title)).toBeVisible();

  const card = cardByTitle(a, title);
  const samples: number[] = [];
  let at = first!;
  for (let i = 0; i < MUTATIONS; i++) {
    const next = at === first ? second! : first!;
    const seen = seenInColumn(b, title, next);
    await card.focus();
    await a.keyboard.press(next === second ? "Alt+Shift+ArrowRight" : "Alt+Shift+ArrowLeft");
    // From the moment A sent the write (the commit happens inside this window, so this is an upper bound
    // on commit-to-visible) to the card appearing in B.
    const seenAt = await seen;
    samples.push(seenAt - (await sentAt(a)));
    await expect(card).not.toHaveAttribute("aria-busy", "true");
    at = next;
  }

  const s = summarizeLatencies(samples);
  console.log(
    `[realtime-latency] ${s.count} mutations, A write sent -> visible in B (ms): min ${s.min} p50 ${s.p50} p95 ${s.p95} p99 ${s.p99} max ${s.max} mean ${s.mean.toFixed(1)}; target p95 ${P95_TARGET_MS}`,
  );
  await test.info().attach("realtime-latency.json", {
    body: JSON.stringify({ ...s, target: P95_TARGET_MS, samples }),
    contentType: "application/json",
  });
  expect(s.count).toBe(MUTATIONS);
  expect(s.p95).toBeLessThanOrEqual(P95_TARGET_MS);
});
