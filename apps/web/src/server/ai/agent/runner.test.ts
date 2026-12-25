import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_MAX_TOOL_CALLS } from "@teamboard/shared/agent";
import { systemOrgContext } from "@/server/kit/system-context";
import { MCP_TOOL_NAMES } from "@/server/endpoints/mcp";
import { LAUNCH_TOKEN_ENV } from "@/server/mcp/launch";
import { createFakeProvider } from "../fake";
import { FEATURE_TOOLS } from "../prompts/agent";
import { LlmError } from "../provider";
import { parseDigest, validateBottlenecks, validateDigest, validateTriage } from "./features";
import { AGENT_CLI_TIMEOUT_MS, buildAgentArgs, runAgent, toEvidence } from "./runner";

const SECRET = ["unit", "test", "launch", "key"].join("-");
const ctx = systemOrgContext("org-1", { userId: "user-1", role: "member" });

/** A node script standing in for `claude`: emits the stream-json events a tool-using run produces. */
const STUB = `#!/usr/bin/env node
const fs = require("fs");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync(process.env.STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), input }));
  const n = Number(process.env.STUB_CALLS || 2);
  const out = (o) => console.log(JSON.stringify(o));
  for (let i = 1; i <= n; i++) {
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t" + i, name: "mcp__teamboard__column_stats", input: { boardId: "b1" } }] } });
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" + i, is_error: false, content: [{ type: "text", text: JSON.stringify({ columns: [], n: i }) }] }] } });
  }
  out({ type: "result", subtype: "success", is_error: false, result: '{"findings":[]}', usage: { input_tokens: 90, output_tokens: 10 }, total_cost_usd: 0.0123, modelUsage: { "claude-sonnet-test": {} } });
});
`;

describe("agent runner", () => {
  describe("claude-cli path (stub executable)", () => {
    let dir: string;
    let stub: string;
    let log: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "agent-"));
      stub = join(dir, "claude");
      log = join(dir, "log.json");
      await writeFile(stub, STUB);
      await chmod(stub, 0o755);
      process.env.STUB_LOG = log;
    });
    afterAll(async () => {
      delete process.env.STUB_LOG;
      delete process.env.STUB_CALLS;
      await rm(dir, { recursive: true, force: true });
    });

    const run = () =>
      runAgent(
        {
          feature: "sprint_bottlenecks",
          system: "SYS",
          user: "BOARD_ID: {{BOARD_ID}}",
          ctx,
          boardId: "b1",
          provider: {
            id: "claude-cli",
            generate: async () => Promise.reject(new Error("unused")),
            stream: () => {
              throw new Error("unused");
            },
          },
        },
        { secret: SECRET, webDir: "/abs/apps/web", path: stub },
      );

    it("records the tool calls of the event stream and the usage", async () => {
      process.env.STUB_CALLS = "2";
      const res = await run();
      expect(res.calls.map((c) => [c.seq, c.tool, c.ok])).toEqual([
        [1, "column_stats", true],
        [2, "column_stats", true],
      ]);
      expect(res.calls[0]!.args).toEqual({ boardId: "b1" });
      expect(res.calls[1]!.resultDigest.preview).toContain('"n":2');
      expect(res.usage).toEqual({ inputTokens: 90, outputTokens: 10 });
      expect(res.model).toBe("claude-sonnet-test");
      expect(res.costUsd).toBe(0.0123);
      expect(res.text).toBe('{"findings":[]}');
    });

    it("launches only the read-only MCP tools of the feature, with no built-in tool and a signed token", async () => {
      process.env.STUB_CALLS = "1";
      await run();
      const { argv, input } = JSON.parse(await readFile(log, "utf8")) as {
        argv: string[];
        input: string;
      };
      expect(input).toBe("BOARD_ID: b1"); // the live model gets the real id
      expect(argv[argv.indexOf("--tools") + 1]).toBe("");
      const allowed = argv.slice(argv.indexOf("--allowedTools") + 1, argv.indexOf("--mcp-config"));
      expect(allowed).toEqual(FEATURE_TOOLS.sprint_bottlenecks.map((t) => `mcp__teamboard__${t}`));
      expect(argv).toContain("--strict-mcp-config");
      expect(argv[argv.indexOf("--setting-sources") + 1]).toBe(""); // no user settings, CLAUDE.md or hooks
      expect(argv.join(" ")).not.toMatch(/Bash|Write|Edit|Read\b|WebFetch/);
      const cfg = JSON.parse(argv[argv.indexOf("--mcp-config") + 1]!) as {
        mcpServers: { teamboard: { args: string[]; env: Record<string, string> } };
      };
      const server = cfg.mcpServers.teamboard;
      expect(server.args).toEqual([
        "--dir",
        "/abs/apps/web",
        "exec",
        "tsx",
        "scripts/mcp-stdio.ts",
      ]);
      expect(server.env[LAUNCH_TOKEN_ENV]).toMatch(/^tbmcp1\./);
      const token = server.env[LAUNCH_TOKEN_ENV]!.split(".")[1]!;
      const { exp } = JSON.parse(Buffer.from(token, "base64url").toString()) as { exp: number };
      expect(exp - Date.now() / 1000).toBeLessThanOrEqual(AGENT_CLI_TIMEOUT_MS / 1000 + 60);
      expect(JSON.stringify(cfg)).not.toContain(SECRET);
      expect(argv[argv.indexOf("--max-turns") + 1]).toBe(String(AGENT_MAX_TOOL_CALLS + 2));
    });

    it("stops a run that exceeds the tool-call cap", async () => {
      process.env.STUB_CALLS = String(AGENT_MAX_TOOL_CALLS + 1);
      await expect(run()).rejects.toMatchObject({ name: "LlmError", kind: "exit" });
    }, 20_000);
  });

  it("every feature tool is a real read-only MCP tool, and no feature has more than the server offers", () => {
    for (const tools of Object.values(FEATURE_TOOLS)) {
      for (const t of tools) expect(MCP_TOOL_NAMES).toContain(t);
    }
    expect(() =>
      buildAgentArgs({
        feature: "audit_digest",
        system: "s",
        mcpConfig: "{}",
        maxToolCalls: 8,
        model: "opus",
      }),
    ).toThrow();
  });

  it("in-process path rejects a trace that is not JSON", async () => {
    await expect(
      runAgent({
        feature: "backlog_triage",
        system: "s",
        user: "u",
        ctx,
        provider: createFakeProvider([{ text: "no json here" }]),
      }),
    ).rejects.toBeInstanceOf(LlmError);
  });

  describe("validators", () => {
    const tasks = [
      { id: "t1", number: 1, title: "A", version: 1, priority: "low" as const, assigneeId: null },
      { id: "t2", number: 2, title: "B", version: 1, priority: "high" as const, assigneeId: "m1" },
    ];
    it("triage drops no-ops, unknown tasks and non-members", () => {
      const text = JSON.stringify({
        suggestions: [
          { taskNumber: 2, priority: "high", reason: "same" },
          { taskNumber: 1, priority: "high", assigneeId: "stranger", reason: "x" },
          { taskNumber: 3, priority: "high", reason: "x" },
          { taskNumber: 1, priority: "high", assigneeId: "m1", reason: "ok" },
        ],
      });
      const v = validateTriage(text, tasks, new Set(["m1"]));
      expect(v.items.map((s) => s.taskId)).toEqual(["t1"]);
      expect(v.dropped).toBe(3);
    });
    it("triage accepts an answer wrapped in a code fence", () => {
      const v = validateTriage(
        "```json\n" +
          JSON.stringify({ suggestions: [{ taskNumber: 1, priority: "urgent", reason: "r" }] }) +
          "\n```",
        tasks,
        new Set(),
      );
      expect(v.items).toHaveLength(1);
    });
    it("bottlenecks need a successful recorded call", () => {
      const ev = toEvidence(
        [
          {
            seq: 1,
            tool: "column_stats",
            args: {},
            ok: false,
            errorCode: "x",
            resultDigest: { sha256: "a", bytes: 1, preview: "p" },
            at: "",
          },
          {
            seq: 2,
            tool: "column_stats",
            args: {},
            ok: true,
            resultDigest: { sha256: "b", bytes: 1, preview: "p" },
            at: "",
          },
        ],
        true,
      );
      const f = { kind: "growing_queue", subject: "s", summary: "m", severity: "low" };
      const v = validateBottlenecks(
        JSON.stringify({
          findings: [
            { ...f, evidenceSeqs: [1] },
            { ...f, evidenceSeqs: [1, 2] },
          ],
        }),
        ev,
      );
      expect(v.items).toHaveLength(1);
      expect(v.items[0]!.evidence.map((e) => e.seq)).toEqual([2]);
    });
    it("digest strips unknown citations and drops items left without one", () => {
      const parsed = parseDigest(
        JSON.stringify({
          items: [
            { kind: "risk", text: "t", citations: ["e1", "zz"] },
            { kind: "risk", text: "u", citations: ["zz"] },
          ],
        }),
      )!;
      const v = validateDigest(parsed, new Set(["e1"]));
      expect(v.items).toEqual([{ kind: "risk", text: "t", citations: ["e1"] }]);
      expect(v.removedCitations).toBe(2);
      expect(parseDigest("nope")).toBeNull();
    });
  });
});
