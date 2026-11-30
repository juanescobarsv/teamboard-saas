import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SPLITS, SUITES, type RunResult } from "./types";

export const RESULTS_DIR = fileURLToPath(new URL("../results/", import.meta.url));

const Scores = z.record(z.string(), z.number().nullable());

export const RunResultSchema = z.object({
  suite: z.enum(SUITES),
  split: z.enum(SPLITS),
  provider: z.string(),
  model: z.string(),
  date: z.iso.date(),
  datasetVersion: z.string(),
  datasetHash: z.string(),
  subject: z.string(),
  judgeModel: z.string().nullable(),
  cases: z.number().int(),
  errors: z.number().int(),
  scores: Scores,
  priceTableAsOf: z.string(),
  results: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      latencyMs: z.number(),
      model: z.string().nullable(),
      costUsd: z.number().nullable(),
      error: z.string().nullable(),
      scores: Scores,
    }),
  ),
});

/** One file per date, provider and model; it holds one run per suite and split. */
export const ResultsFileSchema = z.object({ runs: z.array(RunResultSchema) });
export type ResultsFile = z.infer<typeof ResultsFileSchema>;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-|-$/g, "");

export function resultsFileName(run: Pick<RunResult, "date" | "provider" | "model">): string {
  return `${run.date}-${slug(run.provider)}-${slug(run.model)}.json`;
}

/** Writes the run into its file, replacing an earlier run of the same suite and split. */
export function writeRun(run: RunResult, dir: string = RESULTS_DIR): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, resultsFileName(run));
  const prev = existsSync(path)
    ? ResultsFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).runs
    : [];
  const runs = [...prev.filter((r) => r.suite !== run.suite || r.split !== run.split), run];
  runs.sort((a, b) => `${a.suite}:${a.split}`.localeCompare(`${b.suite}:${b.split}`));
  writeFileSync(path, `${JSON.stringify({ runs }, null, 2)}\n`);
  return path;
}

/** Every run in every results file of the directory (none when it does not exist). */
export function readRuns(dir: string = RESULTS_DIR): RunResult[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => {
      const parsed = ResultsFileSchema.safeParse(JSON.parse(readFileSync(join(dir, f), "utf8")));
      if (!parsed.success) throw new Error(`${f}: ${z.prettifyError(parsed.error)}`);
      return parsed.data.runs;
    });
}
