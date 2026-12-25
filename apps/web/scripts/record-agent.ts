import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentFeature } from "@teamboard/shared/agent";
import { withOrgTx } from "../src/db/tx";
import { DEMO_USERS_BY_ORG, SEED_BOARDS, SEED_ORGS, SEED_USERS } from "../src/lib/seed-manifest";
import { loadRootEnv } from "../src/lib/root-env";
import { agentPrompt } from "../src/server/ai/agent/requests";
import { runAgent, type AgentRunResult } from "../src/server/ai/agent/runner";
import { parseFinal } from "../src/server/ai/agent/features";
import { createClaudeCliProvider } from "../src/server/ai/claude-cli";
import { assertNotCi, writeIndex } from "../src/server/ai/record";
import { replayKey, type Recording } from "../src/server/ai/replay";
import { loadOrgName } from "../src/server/repo/ai-context";
import type { OrgContext } from "../src/server/auth/org-context";
import { systemOrgContext } from "../src/server/kit/system-context";
import { z } from "zod";

/**
 * Records the demo's agent runs for the `replay` provider (fixtures/llm/agent). Local only.
 *
 *   Live (claude CLI, real tool use over the stdio MCP server; needs a seeded database):
 *     pnpm --filter @teamboard/web exec tsx scripts/record-agent.ts --provider claude-cli [--feature backlog_triage] [--board seed-board-acme-platform]
 *   Scripted (no model: a rule-based planner reads the same tools and writes the answer):
 *     pnpm --filter @teamboard/web exec tsx scripts/record-agent.ts --provider scripted
 *
 * A recording is the trace of one run: the tool calls (`$board` for the board id) and the final
 * answer. Replay re-executes the calls against the live database, so evidence is always real.
 */
type Provider = "scripted" | "claude-cli";
type Item = Record<string, unknown>;

const text = (v: unknown): string =>
  v && typeof v === "object" && "text" in v ? String((v as { text: unknown }).text) : "";

async function scripted(
  feature: AgentFeature,
  ctx: OrgContext,
  boardId: string,
): Promise<AgentRunResult> {
  const { createTeamboardMcp } = await import("../src/server/mcp/server");
  const mcp = createTeamboardMcp(ctx);
  const call = async (tool: string, args: unknown) => {
    const out = await mcp.callTool(tool, args);
    if (!out.ok) throw new Error(`${tool}: ${out.error.message}`);
    return out.data as Item;
  };
  let final: unknown;
  if (feature === "backlog_triage") {
    const backlog = (await call("list_backlog_items", { boardId, limit: 50 })).items as Item[];
    const load = (await call("assignee_load", { boardId })).assignees as Item[];
    const today = new Date().toISOString().slice(0, 10);
    const free = load
      .filter((a) => a.assigneeId)
      .sort((a, b) => Number(a.open) - Number(b.open))[0];
    const suggestions: Item[] = [];
    for (const t of backlog) {
      if (suggestions.length >= 8) break;
      const overdue = typeof t.dueDate === "string" && t.dueDate < today;
      if (overdue && (t.priority === "low" || t.priority === "medium")) {
        suggestions.push({
          taskNumber: t.number,
          priority: "high",
          assigneeId: null,
          reason: `Past its due date and still rated ${String(t.priority)}.`,
        });
      } else if (!t.assigneeId && free && (t.priority === "high" || t.priority === "urgent")) {
        suggestions.push({
          taskNumber: t.number,
          priority: t.priority,
          assigneeId: free.assigneeId,
          reason: `High-priority work with no owner; ${text(free.name)} has the lightest open load.`,
        });
      }
    }
    final = { suggestions };
  } else if (feature === "sprint_bottlenecks") {
    const cols = (await call("column_stats", { boardId })).columns as Item[];
    const load = (await call("assignee_load", { boardId })).assignees as Item[];
    const backlog = (await call("list_backlog_items", { boardId, limit: 50 })).items as Item[];
    const stats = await call("board_stats", { boardId });
    const findings: Item[] = [];
    const open = cols.filter((c) => !c.isDone);
    const mean = open.reduce((n, c) => n + Number(c.count), 0) / Math.max(1, open.length);
    for (const c of open) {
      if (Number(c.count) >= Math.max(4, mean * 1.5) || Number(c.oldestAgeDays ?? 0) >= 21)
        findings.push({
          kind: "growing_queue",
          subject: text(c.name),
          summary: `The ${text(c.name)} column holds more work than the others and its oldest task has waited longest.`,
          severity: "medium",
          evidenceSeqs: [1],
        });
    }
    if (Number(stats.overdue) > 0)
      findings.push({
        kind: "blocked_or_stale",
        subject: "Overdue tasks",
        summary: "Open tasks are past their due date.",
        severity: Number(stats.overdue) >= 3 ? "high" : "medium",
        evidenceSeqs: [4, 3],
      });
    const stale = backlog.filter((t) => Number(t.ageDays) >= 30).slice(0, 2);
    for (const t of stale)
      findings.push({
        kind: "blocked_or_stale",
        subject: `T${String(t.number)}`,
        summary: `Task T${String(t.number)} has been open for over a month.`,
        severity: "low",
        evidenceSeqs: [3],
      });
    const meanOpen = load.reduce((n, a) => n + Number(a.open), 0) / Math.max(1, load.length);
    for (const a of load) {
      if (a.assigneeId && (Number(a.open) >= Math.max(5, meanOpen * 1.5) || Number(a.overdue) >= 2))
        findings.push({
          kind: "overloaded_assignee",
          subject: text(a.name),
          summary: `${text(a.name)} carries more open or overdue work than the rest of the team.`,
          severity: "medium",
          evidenceSeqs: [2],
        });
    }
    final = { findings: findings.slice(0, 6) };
  } else {
    const events = (await call("recent_audit_events", { limit: 50 })).events as Item[];
    const byAction = new Map<string, string[]>();
    for (const e of events)
      byAction.set(String(e.action), [...(byAction.get(String(e.action)) ?? []), String(e.id)]);
    const ranked = [...byAction].sort((a, b) => b[1].length - a[1].length);
    const RISKY = /role_changed|removed|deleted|archived|billing/;
    const items: Item[] = ranked
      .filter(([a]) => !RISKY.test(a))
      .slice(0, 3)
      .map(([action, ids]) => ({
        kind: "highlight",
        text: `${ids.length} "${action}" events were recorded in the latest activity.`,
        citations: ids.slice(0, 3),
      }));
    for (const [action, ids] of ranked.filter(([a]) => RISKY.test(a)).slice(0, 3))
      items.push({
        kind: "risk",
        text: `Review the "${action}" events: they change access or billing.`,
        citations: ids.slice(0, 3),
      });
    final = { items };
  }
  const calls = mcp.recorder.calls();
  const bytes = calls.reduce((n, c) => n + c.resultDigest.bytes, 0);
  return {
    text: JSON.stringify(final),
    usage: {
      inputTokens: Math.ceil(bytes / 4),
      outputTokens: Math.ceil(JSON.stringify(final).length / 4),
    },
    model: "scripted",
    latencyMs: 0,
    calls,
    costUsd: null,
  };
}

const swapBoard = (v: unknown, boardId: string | undefined): unknown => {
  if (boardId && v === boardId) return "$board";
  if (Array.isArray(v)) return v.map((x) => swapBoard(x, boardId));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swapBoard(x, boardId)]));
  return v;
};

async function record(opts: {
  provider: Provider;
  feature: AgentFeature;
  ctx: OrgContext;
  scope: { boardName: string; boardId: string } | { orgName: string };
}): Promise<Recording> {
  const { system, user } = agentPrompt(opts.feature, opts.scope);
  const boardId = "boardId" in opts.scope ? opts.scope.boardId : undefined;
  let result: AgentRunResult;
  if (opts.provider === "scripted") {
    result = await scripted(opts.feature, opts.ctx, boardId ?? "");
  } else {
    result = await runAgent(
      {
        feature: opts.feature,
        system,
        user,
        ctx: opts.ctx,
        boardId,
        provider: createClaudeCliProvider(),
      },
      { secret: process.env.BETTER_AUTH_SECRET ?? "", webDir: process.cwd() },
    );
  }
  const final = parseFinal(result.text, z.unknown()) ?? JSON.parse(result.text);
  const trace = {
    calls: result.calls.map((c) => ({ tool: c.tool, args: swapBoard(c.args, boardId) })),
    final,
  };
  return {
    key: replayKey(opts.feature, { system, user }),
    feature: opts.feature,
    input: { system, user },
    chunks: [JSON.stringify(trace)],
    usage: result.usage,
    model: result.model,
    date: new Date().toISOString().slice(0, 10),
    provider: opts.provider,
  };
}

async function main() {
  assertNotCi();
  loadRootEnv();
  const args = process.argv.slice(2);
  const flag = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const provider = (flag("--provider") ?? "scripted") as Provider;
  if (provider !== "scripted" && provider !== "claude-cli")
    throw new Error("--provider scripted|claude-cli");
  const dir = resolve(flag("--out") ?? "fixtures/llm/agent");
  const only = flag("--feature") as AgentFeature | undefined;
  const board = flag("--board");
  await mkdir(dir, { recursive: true });
  for (const [key, org] of Object.entries(SEED_ORGS)) {
    const demo = DEMO_USERS_BY_ORG[key as keyof typeof DEMO_USERS_BY_ORG];
    const ctx = systemOrgContext(org.id, { userId: SEED_USERS[demo.owner].id, role: "owner" });
    const jobs: Parameters<typeof record>[0][] = [];
    for (const b of SEED_BOARDS.filter((x) => x.org === key && (!board || x.id === board))) {
      for (const feature of ["backlog_triage", "sprint_bottlenecks"] as const)
        jobs.push({ provider, feature, ctx, scope: { boardName: b.name, boardId: b.id } });
    }
    if (!board) {
      const orgName = await withOrgTx(ctx, (tx) => loadOrgName(tx, org.id));
      jobs.push({ provider, feature: "audit_digest", ctx, scope: { orgName } });
    }
    for (const job of jobs.filter((j) => !only || j.feature === only)) {
      const rec = await record(job);
      await writeFile(resolve(dir, `${rec.key}.json`), `${JSON.stringify(rec, null, 2)}\n`);
      const t = JSON.parse(rec.chunks[0]!) as { calls: unknown[] };
      console.log(
        `${provider} ${job.feature} ${"boardName" in job.scope ? job.scope.boardName : org.name}: ${t.calls.length} calls, ${rec.usage.inputTokens}+${rec.usage.outputTokens} tokens`,
      );
    }
  }
  await writeIndex(dir);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
