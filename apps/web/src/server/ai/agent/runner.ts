import { z } from "zod";
import {
  AGENT_MAX_TOOL_CALLS,
  type AgentFeature,
  type ToolEvidence,
} from "@teamboard/shared/agent";
import { LLM_MODELS } from "@teamboard/shared/ai";
import type { OrgContext } from "@/server/auth/org-context";
import { mcpConfigFor, mintLaunchToken } from "@/server/mcp/launch";
import { ToolCallRecorder, type ToolCallRecord } from "@/server/mcp/recorder";
import { createTeamboardMcp } from "@/server/mcp/server";
import { isObj, parseJson, parseResult, runLines, usageOf } from "../claude-cli";
import {
  AGENT_MAX_OUTPUT_TOKENS,
  AGENT_MODELS,
  BOARD_PLACEHOLDER,
  FEATURE_TOOLS,
} from "../prompts/agent";
import { LlmError, type LlmProvider, type LlmUsage } from "../provider";

export const AGENT_CLI_TIMEOUT_MS = 180_000;
const MCP_PREFIX = "mcp__teamboard__";

export type AgentRunInput = {
  feature: AgentFeature;
  system: string;
  /** May contain `BOARD_PLACEHOLDER`; a live model gets the real board ID, replay keys keep the placeholder. */
  user: string;
  ctx: OrgContext;
  boardId?: string;
  provider: LlmProvider;
  maxToolCalls?: number;
  /** Live model override (evals compare models); default `AGENT_MODELS[feature]`. */
  model?: string;
  signal?: AbortSignal;
};

export type AgentRunResult = {
  /** The model's final answer, still unvalidated. */
  text: string;
  usage: LlmUsage;
  model: string;
  latencyMs: number;
  calls: readonly ToolCallRecord[];
  /** `total_cost_usd` as the CLI reports it (API-equivalent); null when the provider reports none. */
  costUsd: number | null;
};

export type CliAgentConfig = {
  /** Secret that signs the launch token (`BETTER_AUTH_SECRET`). */
  secret: string;
  /** Absolute path of `apps/web`, so the stdio server starts from outside the workspace. */
  webDir: string;
  path?: string;
  timeoutMs?: number;
};

/**
 * What a replay recording or a fake script holds: the tool calls the agent made and its answer.
 * `$board` in an argument stands for the board of the run. The runner executes the calls itself,
 * in-process, through the same server as a live agent, so every call is validated, permission
 * checked and recorded.
 */
export const TraceSchema = z.object({
  calls: z
    .array(
      z.object({
        tool: z.string().min(1).max(80),
        args: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .max(50),
  final: z.unknown(),
});
export type Trace = z.infer<typeof TraceSchema>;

const withBoard = (value: unknown, boardId: string | undefined): unknown => {
  if (value === "$board") return boardId ?? "";
  if (Array.isArray(value)) return value.map((v) => withBoard(v, boardId));
  if (isObj(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withBoard(v, boardId)]));
  return value;
};

function parseTrace(text: string): Trace {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new LlmError("unparsable", "agent trace is not JSON");
  const parsed = TraceSchema.safeParse(parseJson(text.slice(start, end + 1)));
  if (!parsed.success) throw new LlmError("unparsable", "agent trace has the wrong shape");
  return parsed.data;
}

/** Replay and fake: one provider call returns the trace; the tool calls run in-process. */
async function runInProcess(input: AgentRunInput, cap: number): Promise<AgentRunResult> {
  const mcp = createTeamboardMcp(input.ctx);
  const allowed = new Set<string>(FEATURE_TOOLS[input.feature]);
  const res = await input.provider.generate({
    feature: input.feature,
    model: AGENT_MODELS[input.feature],
    system: input.system,
    user: input.user,
    maxOutputTokens: AGENT_MAX_OUTPUT_TOKENS,
    signal: input.signal,
  });
  const trace = parseTrace(res.text);
  // Calls beyond the cap are never executed or recorded.
  for (const call of trace.calls.slice(0, cap)) {
    const args = withBoard(call.args, input.boardId);
    if (!allowed.has(call.tool)) {
      mcp.recorder.record({
        tool: call.tool,
        args,
        ok: false,
        errorCode: "not_allowed",
        result: { code: "not_allowed", message: "tool is not available to this feature" },
      });
      continue;
    }
    await mcp.callTool(call.tool, args);
  }
  return {
    text: JSON.stringify(trace.final ?? null),
    usage: res.usage,
    model: res.model,
    latencyMs: res.latencyMs,
    calls: mcp.recorder.calls(),
    costUsd: null,
  };
}

/**
 * Flags of a live agent run, checked against `claude --help` (Claude Code 2.1.332): `--tools ""`
 * removes every built-in tool (no Bash, no file access); `--allowedTools` lists only this
 * feature's read-only MCP tools; `--strict-mcp-config` loads nothing but the config given;
 * `--setting-sources ""` keeps the operator's user settings, CLAUDE.md and plugin hooks out of the
 * request; the turn cap is the tool-call cap plus the final answer.
 */
export function buildAgentArgs(opts: {
  feature: AgentFeature;
  system: string;
  mcpConfig: string;
  maxToolCalls: number;
  model?: string;
}): string[] {
  const model = opts.model ?? AGENT_MODELS[opts.feature];
  if (!(LLM_MODELS as readonly string[]).includes(model)) throw new Error(`unknown model ${model}`);
  return [
    "-p",
    "--model",
    model,
    "--tools",
    "",
    "--allowedTools",
    ...FEATURE_TOOLS[opts.feature].map((t) => `${MCP_PREFIX}${t}`),
    "--mcp-config",
    opts.mcpConfig,
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--system-prompt",
    opts.system,
    "--no-session-persistence",
    "--disable-slash-commands",
    "--max-turns",
    String(opts.maxToolCalls + 2),
    "--output-format",
    "stream-json",
    "--verbose",
  ];
}

const textOf = (content: unknown): unknown => {
  const raw = Array.isArray(content)
    ? content.map((c) => (isObj(c) && typeof c.text === "string" ? c.text : "")).join("")
    : content;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** Live path: `claude -p` with the stdio MCP server; tool calls are recorded from its event stream. */
async function runCli(
  input: AgentRunInput,
  cap: number,
  cfg: CliAgentConfig,
): Promise<AgentRunResult> {
  const started = Date.now();
  const timeoutMs = cfg.timeoutMs ?? AGENT_CLI_TIMEOUT_MS;
  // The token only has to outlive the run.
  const token = mintLaunchToken(input.ctx, cfg.secret, {
    ttlSeconds: Math.ceil(timeoutMs / 1000) + 60,
  });
  const args = buildAgentArgs({
    feature: input.feature,
    system: input.system,
    mcpConfig: mcpConfigFor(token, "pnpm", cfg.webDir),
    maxToolCalls: cap,
    model: input.model,
  });
  const user = input.user.replaceAll(BOARD_PLACEHOLDER, input.boardId ?? "");
  const abort = new AbortController();
  input.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  const recorder = new ToolCallRecorder();
  const pending = new Map<string, { tool: string; args: unknown }>();
  let uses = 0;
  let final:
    { text?: string; usage?: LlmUsage; model?: string; costUsd: number | null } | undefined;

  for await (const line of runLines(
    cfg.path || process.env.CLAUDE_CLI_PATH?.trim() || "claude",
    args,
    user,
    timeoutMs,
    abort.signal,
  )) {
    const ev = parseJson(line);
    if (!isObj(ev)) continue;
    const content =
      isObj(ev.message) && Array.isArray(ev.message.content) ? ev.message.content : [];
    if (ev.type === "assistant") {
      for (const part of content) {
        if (!isObj(part) || part.type !== "tool_use") continue;
        uses += 1;
        if (uses > cap) {
          abort.abort();
          throw new LlmError("exit", `agent exceeded ${cap} tool calls`);
        }
        pending.set(String(part.id), {
          tool: String(part.name).replace(MCP_PREFIX, ""),
          args: part.input,
        });
      }
    } else if (ev.type === "user") {
      for (const part of content) {
        if (!isObj(part) || part.type !== "tool_result") continue;
        const call = pending.get(String(part.tool_use_id));
        if (!call) continue;
        const result = textOf(part.content);
        const ok = part.is_error !== true;
        recorder.record({
          ...call,
          ok,
          errorCode: ok
            ? undefined
            : isObj(result) && isObj(result.error)
              ? String(result.error.code)
              : "error",
          result,
        });
      }
    } else if (ev.type === "result") {
      const parsed = parseResult(ev);
      final = {
        text: parsed.text,
        usage: parsed.usage ?? usageOf(ev.usage),
        model: parsed.model,
        costUsd: typeof ev.total_cost_usd === "number" ? ev.total_cost_usd : null,
      };
    }
  }
  if (!final?.text?.trim()) throw new LlmError("unparsable", "agent produced no answer");
  return {
    text: final.text,
    usage: final.usage ?? { inputTokens: 0, outputTokens: 0 },
    model: final.model ?? input.model ?? AGENT_MODELS[input.feature],
    latencyMs: Date.now() - started,
    calls: recorder.calls(),
    costUsd: final.costUsd,
  };
}

/** Runs one agent, capped at `AGENT_MAX_TOOL_CALLS` tool calls. The context never comes from the model. */
export async function runAgent(
  input: AgentRunInput,
  cli?: CliAgentConfig,
): Promise<AgentRunResult> {
  const cap = Math.min(input.maxToolCalls ?? AGENT_MAX_TOOL_CALLS, AGENT_MAX_TOOL_CALLS);
  if (input.provider.id === "claude-cli") {
    if (!cli) throw new LlmError("not_configured", "claude-cli agent needs CliAgentConfig");
    return runCli(input, cap, cli);
  }
  return runInProcess(input, cap);
}

/** Records as the UI shows them. Without `audit:read` the arguments and the result preview are hidden. */
export function toEvidence(
  calls: readonly ToolCallRecord[],
  canSeeDetail: boolean,
): ToolEvidence[] {
  return calls.map((c) => ({
    seq: c.seq,
    tool: c.tool,
    args: canSeeDetail && isObj(c.args) ? c.args : null,
    ok: c.ok,
    ...(c.errorCode ? { errorCode: c.errorCode } : {}),
    digest: {
      sha256: c.resultDigest.sha256,
      bytes: c.resultDigest.bytes,
      preview: canSeeDetail ? c.resultDigest.preview : null,
    },
  }));
}
