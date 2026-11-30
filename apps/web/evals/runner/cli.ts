import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { AI_PROVIDER_IDS } from "@teamboard/shared/ai";
import { createProvider, isLiveProvider, type LlmProvider } from "@/server/ai";
import { RECORDINGS } from "../../fixtures/llm/replay";
import { closeGuardDb, consumeDailyGuard } from "@/server/ai/budget";
import { DATASET_V1_SHA256, loadDataset } from "../dataset";
import { evalDailyLimit, withEvalGuard } from "./guard";
import { createJudge } from "./judge";
import { createRecorder, EVAL_RECORDINGS_DIR, loadRecordings, type Recorder } from "./recorder";
import { RESULTS_DIR, writeRun } from "./results";
import { runSuite } from "./run";
import { subjectFor } from "./subjects";
import { SPLITS, SUITES, type RunResult } from "./types";

const Args = z.object({
  suite: z.enum(SUITES),
  split: z.enum(SPLITS).default("dev"),
  provider: z.enum(AI_PROVIDER_IDS).default("replay"),
  out: z.string().optional(),
  limit: z.coerce.number().int().positive().optional(),
  judge: z.boolean().default(true),
  /** Live runs: record every call into this directory (record-through, see `recorder.ts`). */
  record: z.string().optional(),
  /** Replay runs: recordings served besides the app's index (default: the eval recordings). */
  recordings: z.string().default(EVAL_RECORDINGS_DIR),
});
export type CliArgs = z.infer<typeof Args>;

/**
 * `--suite nl|summary|injection --split dev|heldout --provider claude-cli|replay|fake [--limit N]
 * [--out DIR] [--no-judge] [--record DIR] [--recordings DIR]`
 */
export function parseArgs(argv: readonly string[]): CliArgs {
  const raw: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--no-judge") raw.judge = false;
    else if (a.startsWith("--") && argv[i + 1] !== undefined) raw[a.slice(2)] = argv[++i]!;
    else throw new Error(`unexpected argument ${a}`);
  }
  return Args.parse(raw);
}

export type CliDeps = {
  log?: (line: string) => void;
  /** Consumes one `eval` daily-guard unit (default: the Postgres counter). */
  consume?: () => Promise<unknown>;
};

/** Runs one suite and split, writes the results file and returns the run. */
export async function runCli(
  args: CliArgs,
  deps: CliDeps = {},
): Promise<{ run: RunResult; path: string }> {
  const log = deps.log ?? console.log;
  const dataset = loadDataset();
  if (dataset.hash !== DATASET_V1_SHA256)
    throw new Error("dataset v1 changed: its hash no longer matches the pin");
  const consume = deps.consume ?? (() => consumeDailyGuard("eval", evalDailyLimit()));
  const base =
    args.provider === "replay"
      ? createProvider("replay", {
          recordings: { ...RECORDINGS, ...loadRecordings(args.recordings) },
        })
      : createProvider(args.provider);
  if (args.record && !isLiveProvider(base.id))
    throw new Error("--record needs a live provider (claude-cli)");
  const guarded = withEvalGuard(base, consume);
  const recorder: Recorder | null = args.record
    ? createRecorder(guarded, { dir: args.record, log })
    : null;
  const provider: LlmProvider = recorder ?? guarded;
  const judged = args.suite === "summary" && args.judge && args.provider !== "fake";
  const run = await runSuite({
    suite: args.suite,
    split: args.split,
    dataset,
    subject: subjectFor(args.provider, provider),
    provider: args.provider,
    judge: judged ? createJudge(provider) : null,
    limit: args.limit,
    log,
  });
  // Fake runs check the pipeline only; keep them out of the committed results.
  const dir =
    args.out ?? (args.provider === "fake" ? join(tmpdir(), "teamboard-evals") : RESULTS_DIR);
  const path = writeRun(run, dir);
  for (const [k, v] of Object.entries(run.scores)) log(`${k.padEnd(22)} ${v ?? "n/a"}`);
  log(`${run.cases} cases, ${run.errors} errors; wrote ${path}`);
  if (recorder)
    log(
      `recordings: ${recorder.stats.recorded} new, ${recorder.stats.hits} served from ${args.record}`,
    );
  return { run, path };
}

export async function main(argv: readonly string[]): Promise<number> {
  try {
    await runCli(parseArgs(argv));
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return 1;
  } finally {
    await closeGuardDb();
  }
}
