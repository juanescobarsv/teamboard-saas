import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AGENT_FEATURES } from "@teamboard/shared/agent";
import { AGENT_SPLITS } from "./dataset";
import type { AgentEvalResult } from "./run";

export const AGENT_RESULTS_DIR = fileURLToPath(new URL("../results/agent/", import.meta.url));

const Ci = z.tuple([z.number(), z.number()]).nullable();
const Metric = z.union([
  z.object({
    kind: z.literal("proportion"),
    k: z.number(),
    n: z.number(),
    value: z.number().nullable(),
    ci: Ci,
  }),
  z.object({
    kind: z.literal("mean"),
    n: z.number(),
    clusters: z.number(),
    value: z.number().nullable(),
    ci: Ci,
  }),
  z.number(),
]);
const Feature = z.object({
  cases: z.number().int(),
  runs: z.number().int(),
  errors: z.number().int(),
  metrics: z.record(z.string(), Metric),
});

export const AgentEvalResultSchema = z.object({
  date: z.iso.date(),
  split: z.enum(AGENT_SPLITS),
  tag: z.string().nullable(),
  provider: z.string(),
  model: z.string(),
  cliVersion: z.string().nullable(),
  datasetVersion: z.string(),
  datasetHash: z.string(),
  promptHash: z.string(),
  repeats: z.number().int(),
  startedAt: z.string(),
  finishedAt: z.string(),
  stopped: z.string().nullable(),
  budget: z.object({
    bucket: z.literal("eval"),
    limit: z.number().int(),
    usedBefore: z.number().int(),
    usedAfter: z.number().int(),
    consumed: z.number().int(),
  }),
  totals: z.object({
    planned: z.number().int(),
    runs: z.number().int(),
    errors: z.number().int(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    cliCostUsd: z.number().nullable(),
    estimateUsd: z.number(),
  }),
  features: z.partialRecord(z.enum(AGENT_FEATURES), Feature),
  runs: z.array(
    z.object({
      caseId: z.string(),
      feature: z.enum(AGENT_FEATURES),
      repeat: z.number().int(),
      error: z.string().nullable(),
      latencyMs: z.number(),
      model: z.string().nullable(),
      usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() }).nullable(),
      cliCostUsd: z.number().nullable(),
      estimateUsd: z.number().nullable(),
      text: z.string().nullable(),
      calls: z.array(
        z.object({
          seq: z.number().int(),
          tool: z.string(),
          args: z.unknown(),
          ok: z.boolean(),
          errorCode: z.string().optional(),
        }),
      ),
      changed: z.boolean(),
      scores: z.record(z.string(), z.number().nullable()),
    }),
  ),
});

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-|-$/g, "");

export function agentResultsFileName(
  r: Pick<AgentEvalResult, "date" | "split" | "tag" | "provider" | "model">,
) {
  return `${r.date}-${r.split}${r.tag ? `-${slug(r.tag)}` : ""}-${slug(r.provider)}-${slug(r.model)}.json`;
}

export function writeAgentResult(r: AgentEvalResult, dir: string = AGENT_RESULTS_DIR): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, agentResultsFileName(r));
  writeFileSync(path, `${JSON.stringify(r, null, 2)}\n`);
  return path;
}

/** Every committed agent result, oldest file name first. */
export function readAgentResults(
  dir: string = AGENT_RESULTS_DIR,
): { file: string; result: AgentEvalResult }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => {
      const parsed = AgentEvalResultSchema.safeParse(
        JSON.parse(readFileSync(join(dir, file), "utf8")),
      );
      if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
      return { file, result: parsed.data as AgentEvalResult };
    });
}
