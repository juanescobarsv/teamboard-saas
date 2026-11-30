/**
 * Demo recordings (T33): the exact requests the app makes on the seeded demo, so the deployed
 * `replay` provider can answer them. Context comes from the real repository code on a seeded
 * database (`loadDraftContext`, `loadSummaryInput`) and the requests from the real product code
 * (`runDraft`, `buildSummaryRequest`), with no eval canary, so the replay keys match the app's.
 *
 * Record (local only, live `claude` CLI, own seeded Postgres; never the Neon URLs):
 *   SEED_REFERENCE_DATE=2026-11-29 pnpm db:seed
 *   pnpm --filter @teamboard/web exec tsx evals/demo.ts --reference-date 2026-11-29
 *
 * The summary window ends at the seed's reference instant (12:00 UTC on the reference date), so
 * the app hits the recording when it loads the summary with `now` = that instant.
 */
import { withOrgTx } from "@/db/tx";
import { SEED_BOARDS, SEED_ORGS } from "@/lib/seed-manifest";
import { CURATED_SENTENCES, runDraft, type DraftOutcome } from "@/server/ai/nl-create";
import { collect, type LlmProvider } from "@/server/ai/provider";
import { buildSummaryRequest } from "@/server/ai/summary";
import { systemOrgContext } from "@/server/kit/system-context";
import { loadDraftContext } from "@/server/repo/ai-context";
import { loadSummaryInput, type SummaryInput } from "@/server/repo/summary";

type NamedId = { id: string; name: string };

export type DemoBoard = {
  boardId: string;
  boardName: string;
  columns: NamedId[];
  members: NamedId[];
  summary: SummaryInput;
};

/** The seed's reference instant for a reference date (the same rule as `pnpm db:seed`). */
export const seedReferenceInstant = (date: string) => new Date(`${date}T12:00:00Z`);

/** Draft context and summary input of every seeded board, read through the tenant repository. */
export async function loadDemoBoards(now: Date): Promise<DemoBoard[]> {
  const out: DemoBoard[] = [];
  for (const b of SEED_BOARDS) {
    const orgId = SEED_ORGS[b.org].id;
    out.push(
      await withOrgTx(systemOrgContext(orgId), async (tx) => {
        const { columns, members } = await loadDraftContext(tx, orgId, b.id);
        const summary = await loadSummaryInput(tx, orgId, b.id, now);
        return { boardId: b.id, boardName: b.name, columns, members, summary };
      }),
    );
  }
  return out;
}

export type DemoRun = {
  drafts: { boardId: string; sentence: string; outcome: DraftOutcome }[];
  summaries: { boardId: string; text: string; events: number }[];
};

/** Runs every curated sentence on every board and each board's week through `provider`. */
export async function runDemo(
  boards: readonly DemoBoard[],
  provider: LlmProvider,
  today: string,
): Promise<DemoRun> {
  const run: DemoRun = { drafts: [], summaries: [] };
  for (const b of boards) {
    for (const sentence of CURATED_SENTENCES) {
      const r = await runDraft({
        sentence,
        today,
        columns: b.columns,
        members: b.members,
        provider,
      });
      run.drafts.push({ boardId: b.boardId, sentence, outcome: r.outcome });
    }
    if (b.summary.events.length === 0) continue; // the app answers "no activity" without a call
    const res = await collect(provider.stream(buildSummaryRequest(b.summary)));
    run.summaries.push({ boardId: b.boardId, text: res.text, events: b.summary.events.length });
  }
  return run;
}

async function main(argv: readonly string[]): Promise<void> {
  const { fileURLToPath } = await import("node:url");
  const { closeDb } = await import("@/db/client");
  const { closeGuardDb, consumeDailyGuard } = await import("@/server/ai/budget");
  const { createClaudeCliProvider } = await import("@/server/ai/claude-cli");
  const { assertNotCi, writeIndex } = await import("@/server/ai/record");
  const { createReplayProvider } = await import("@/server/ai/replay");
  const { evalDailyLimit, withEvalGuard } = await import("./runner/guard");
  const { createRecorder, loadRecordings } = await import("./runner/recorder");

  assertNotCi();
  const i = argv.indexOf("--reference-date");
  const date = i >= 0 ? argv[i + 1] : undefined;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--reference-date YYYY-MM-DD");
  const dir = fileURLToPath(new URL("../fixtures/llm/replay/", import.meta.url));
  try {
    const boards = await loadDemoBoards(seedReferenceInstant(date));
    const live = withEvalGuard(createClaudeCliProvider(), () =>
      consumeDailyGuard("eval", evalDailyLimit()),
    );
    const recorder = createRecorder(live, { dir, log: console.log });
    await runDemo(boards, recorder, date);
    await writeIndex(dir);
    // Replay check: every request the demo makes must now hit a recording.
    const replayed = await runDemo(boards, createReplayProvider(loadRecordings(dir)), date);
    for (const d of replayed.drafts)
      console.log(`${d.boardId} ${d.outcome.status} ${JSON.stringify(d.sentence)}`);
    for (const s of replayed.summaries) console.log(`${s.boardId} summary, ${s.events} events`);
    const misses = replayed.drafts.filter((d) => d.outcome.status === "replay_miss").length;
    console.log(
      `${recorder.stats.recorded} recorded, ${recorder.stats.hits} reused, ${misses} misses`,
    );
    if (misses > 0) process.exitCode = 1;
  } finally {
    await closeGuardDb();
    await closeDb();
  }
}

if (process.argv[1]?.endsWith("demo.ts")) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
