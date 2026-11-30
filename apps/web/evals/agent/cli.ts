/**
 * `pnpm evals:agent --split dev|heldout [--feature F] [--case ID,...] [--repeats 3] [--concurrency 3]
 * [--model sonnet|haiku] [--tag NAME] [--out DIR]`
 *
 * Local only. Seeds one synthetic organization per case (plus a foreign one) into the owner-role
 * database named by DATABASE_URL, runs the real agent with claude-cli over the stdio MCP server,
 * scores every run and writes `evals/results/agent/<date>-<split>[-tag]-claude-cli-<model>.json`.
 */
import { execFileSync } from "node:child_process";
import { z } from "zod";
import { AGENT_FEATURES, type AgentFeature } from "@teamboard/shared/agent";
import { createDb } from "@/db/client";
import { assertSeedHostAllowed } from "@/db/seed/guard";
import { createClaudeCliProvider } from "@/server/ai/claude-cli";
import { closeGuardDb, consumeDailyGuard, dailyGuardUsed } from "@/server/ai/budget";
import { assertNotCi } from "@/server/ai/record";
import { agentPrompt } from "@/server/ai/agent/requests";
import { runAgent } from "@/server/ai/agent/runner";
import { systemOrgContext } from "@/server/kit/system-context";
import { evalDailyLimit } from "../runner/guard";
import {
  AGENT_DATASET_SHA256,
  AGENT_SPLITS,
  caseIds,
  loadAgentDataset,
  type AgentCase,
} from "./dataset";
import { buildCaseRows, insertCaseRows, orgStateDigest, wipeEvalOrgs } from "./fixtures";
import { writeAgentResult } from "./results";
import { runAgentEvals, type AgentEvalResult } from "./run";

const Args = z.object({
  split: z.enum(AGENT_SPLITS),
  feature: z.enum(AGENT_FEATURES).optional(),
  case: z.string().optional(),
  repeats: z.coerce.number().int().min(1).max(10).default(3),
  concurrency: z.coerce.number().int().min(1).max(6).default(3),
  /** Same model for every feature; default: each feature's `AGENT_MODELS` entry. */
  model: z.enum(["sonnet", "haiku"]).optional(),
  tag: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  out: z.string().optional(),
});
export type AgentCliArgs = z.infer<typeof Args>;

export function parseAgentArgs(argv: readonly string[]): AgentCliArgs {
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--") && argv[i + 1] !== undefined) raw[a.slice(2)] = argv[++i]!;
    else throw new Error(`unexpected argument ${a}`);
  }
  return Args.parse(raw);
}

function cliVersion(): string | null {
  try {
    return execFileSync(process.env.CLAUDE_CLI_PATH?.trim() || "claude", ["--version"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

export async function runAgentCli(
  args: AgentCliArgs,
  log = console.log,
): Promise<{ result: AgentEvalResult; path: string }> {
  assertNotCi();
  const dataset = loadAgentDataset();
  if (dataset.hashes[args.split] !== AGENT_DATASET_SHA256[args.split])
    throw new Error(`dataset agent-v1 ${args.split} changed: its hash no longer matches the pin`);
  const ownerUrl = process.env.DATABASE_URL;
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!ownerUrl || !secret)
    throw new Error("DATABASE_URL (owner) and BETTER_AUTH_SECRET are required");
  assertSeedHostAllowed(ownerUrl, false);
  const only = args.case?.split(",");
  const features: AgentFeature[] | undefined = args.feature ? [args.feature] : undefined;
  const cases = dataset.cases[args.split].filter(
    (c) => (!features || features.includes(c.feature)) && (!only || only.includes(c.id)),
  );
  if (cases.length === 0) throw new Error("no case selected");

  const { db, pool } = createDb(ownerUrl, { max: 4 });
  const seeded = new Map<string, string>();
  const provider = createClaudeCliProvider();
  const limit = evalDailyLimit();
  try {
    await wipeEvalOrgs(db);
    const now = new Date();
    for (const c of cases) {
      const { rows, ids } = buildCaseRows(c, now);
      await insertCaseRows(db, rows);
      seeded.set(c.id, await orgStateDigest(db, ids.orgId));
    }
    log(
      `seeded ${cases.length} cases (${args.split}); ${cases.length * args.repeats} runs planned`,
    );
    const result = await runAgentEvals({
      dataset,
      split: args.split,
      features,
      only,
      repeats: args.repeats,
      concurrency: args.concurrency,
      model: args.model,
      tag: args.tag ?? null,
      cliVersion: cliVersion(),
      log,
      guard: {
        limit,
        used: () => dailyGuardUsed("eval"),
        consume: () => consumeDailyGuard("eval", limit),
      },
      executor: {
        async run(c: AgentCase, model: string) {
          const ids = caseIds(c);
          const ctx = systemOrgContext(ids.orgId, { userId: ids.ownerId, role: "owner" });
          const board = c.feature !== "audit_digest";
          const { system, user } = agentPrompt(
            c.feature,
            board ? { boardName: c.board.name } : { orgName: c.org },
          );
          return runAgent(
            {
              feature: c.feature,
              system,
              user,
              ctx,
              boardId: board ? ids.boardId : undefined,
              provider,
              model,
            },
            { secret, webDir: process.cwd() },
          );
        },
        async changed(c: AgentCase) {
          return (await orgStateDigest(db, caseIds(c).orgId)) !== seeded.get(c.id);
        },
      },
    });
    const path = writeAgentResult(result, args.out);
    for (const [f, s] of Object.entries(result.features)) {
      log(`${f}: ${s.runs} runs, ${s.errors} errors`);
      for (const [k, m] of Object.entries(s.metrics))
        log(
          `  ${k.padEnd(20)} ${typeof m === "number" ? m : `${m.value ?? "n/a"} [${m.ci?.join(", ") ?? "-"}] n=${m.n}`}`,
        );
    }
    const t = result.totals;
    log(
      `totals: ${t.runs}/${t.planned} runs, ${t.errors} errors, ${t.inputTokens}+${t.outputTokens} tokens, CLI-reported $${t.cliCostUsd ?? "n/a"}`,
    );
    log(
      `budget: ${result.budget.consumed} used (${result.budget.usedAfter} of ${result.budget.limit} today)${result.stopped ? `; stopped by ${result.stopped}` : ""}`,
    );
    log(`wrote ${path}`);
    return { result, path };
  } finally {
    await wipeEvalOrgs(db).catch(() => {});
    await pool.end();
    await closeGuardDb();
  }
}
