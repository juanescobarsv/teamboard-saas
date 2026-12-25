import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { createFakeProvider } from "@/server/ai";
import { setActiveProvider } from "@/server/ai/active";
import { triageApply, triageRun } from "@/server/endpoints/ai-agent";
import { draftTask } from "@/server/endpoints/ai-nl";
import { create as createBoard, rename as renameBoard } from "@/server/endpoints/boards";
import { create as createOrg } from "@/server/endpoints/org";
import {
  create as createTask,
  move as moveTask,
  update as updateTask,
} from "@/server/endpoints/tasks";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { dbAvailable } from "@/test/db-harness";
import { limitWrites } from "./write-limits";

const request = vi.hoisted(() => ({ ip: null as string | null }));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (!request.ip) throw new Error("outside a request scope");
    return new Headers({ "x-forwarded-for": request.ip });
  },
}));

describe.skipIf(!dbAvailable)("write rate limits", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  beforeEach(async () => {
    request.ip = null;
    for (const k of ["ORG_CREATE", "BOARD_CREATE", "TASK_CREATE", "TASK_EDIT", "AI"])
      vi.stubEnv(`${k}_RATE_LIMIT_MAX`, "2");
    vi.stubEnv("DEMO_MODE", "false");
    resetEnvCache();
    await w.reset();
    await w.db.owner.db.execute(sql`delete from rate_limits`);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    resetEnvCache();
    await w.close();
  });

  const codes = async (
    n: number,
    call: () => Promise<{ ok: boolean; error?: { code: string } }>,
  ) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const r = await call();
      out.push(r.ok ? "ok" : r.error!.code);
    }
    return out;
  };

  it("refuses the call after the limit on organization, board and task creation and on AI calls", async () => {
    const owner = await w.ctxOf(w.a.users.owner);
    const boardId = w.a.board.id;
    expect(
      await codes(3, () => draftTask.run(owner, { boardId, sentence: "no recording" })),
    ).toEqual(["ok", "ok", "rate_limited"]);
    const task = () =>
      createTask.run(owner, {
        boardId,
        columnId: w.a.columns[0]!.id,
        mutationId: w.id(),
        title: "T",
      });
    expect(await codes(3, task)).toEqual(["ok", "ok", "rate_limited"]);
    const user = await w.userCtxOf(w.b.users.member);
    expect(await codes(3, () => createOrg.run(user, { name: "O" }))).toEqual([
      "ok",
      "ok",
      "rate_limited",
    ]);
    await w.db.owner.db.execute(
      sql`update subscriptions set plan = 'pro' where organization_id = ${w.a.id}`,
    );
    expect(await codes(3, () => createBoard.run(owner, { name: "B" }))).toEqual([
      "ok",
      "ok",
      "rate_limited",
    ]);
  });

  it("refuses task edits and moves after their shared limit, but still answers a retry", async () => {
    const owner = await w.ctxOf(w.a.users.owner);
    const base = { boardId: w.a.board.id, taskId: w.a.tasks[0]!.id };
    let version = 1;
    const edit = async (mutationId = w.id()) => {
      const r = await updateTask.run(owner, {
        ...base,
        mutationId,
        expectedVersion: version,
        title: "T",
      });
      if (r.ok) version = r.data.task.version;
      return r;
    };
    const move = async () => {
      const r = await moveTask.run(owner, {
        ...base,
        mutationId: w.id(),
        expectedVersion: version,
        toColumnId: w.a.columns[1]!.id,
      });
      if (r.ok) version = r.data.task.version;
      return r;
    };
    const first = w.id();
    expect(await codes(1, () => edit(first))).toEqual(["ok"]);
    expect(await codes(2, move)).toEqual(["ok", "rate_limited"]);
    expect(await codes(1, edit)).toEqual(["rate_limited"]);
    expect(await codes(1, () => edit(first))).toEqual(["ok"]);
  });

  it("counts board renames as edits", async () => {
    const owner = await w.ctxOf(w.a.users.owner);
    const rename = () => renameBoard.run(owner, { boardId: w.a.board.id, name: "Renamed" });
    expect(await codes(3, rename)).toEqual(["ok", "ok", "rate_limited"]);
  });

  it("counts applied triage suggestions as edits", async () => {
    vi.stubEnv("TASK_EDIT_RATE_LIMIT_MAX", "1");
    vi.stubEnv("AI_RATE_LIMIT_MAX", "10");
    resetEnvCache();
    const owner = await w.ctxOf(w.a.users.owner);
    const boardId = w.a.board.id;
    const suggestions = [1, 2].map((taskNumber) => ({ taskNumber, priority: "low", reason: "x" }));
    setActiveProvider(
      createFakeProvider([
        {
          text: JSON.stringify({ calls: [], final: { suggestions } }),
          usage: { inputTokens: 1, outputTokens: 1 },
          model: "claude-sonnet-5-5",
        },
      ]),
    );
    try {
      const run = await triageRun.run(owner, { boardId });
      if (!run.ok) throw new Error(run.error.message);
      const { meta } = run.data;
      const source = { feature: "backlog_triage", provider: "fake", runId: meta.runId };
      const rest = [...run.data.suggestions];
      expect(rest).toHaveLength(2);
      const apply = () => triageApply.run(owner, { boardId, source, ...rest.shift()! });
      expect(await codes(2, apply)).toEqual(["ok", "rate_limited"]);
    } finally {
      setActiveProvider(undefined);
    }
  });

  it("answers a retried task creation from its first result, even over the limit", async () => {
    const owner = await w.ctxOf(w.a.users.owner);
    const input = {
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "T",
    };
    expect(await codes(4, () => createTask.run(owner, input))).toEqual(["ok", "ok", "ok", "ok"]);
  });

  const hit = (userId: string) =>
    limitWrites("board", { userId }, {}, w.db.owner.db).then(
      () => "ok",
      (e: { code: string }) => e.code,
    );

  it("counts per user outside the demo, whatever the address", async () => {
    request.ip = "192.0.2.1";
    expect([await hit("u1"), await hit("u1"), await hit("u1"), await hit("u2")]).toEqual([
      "ok",
      "ok",
      "rate_limited",
      "ok",
    ]);
  });

  it("counts per address on the demo, where visitors share the seeded users", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    resetEnvCache();
    request.ip = "192.0.2.1";
    expect([await hit("u1"), await hit("u2"), await hit("u1")]).toEqual([
      "ok",
      "ok",
      "rate_limited",
    ]);
    request.ip = "192.0.2.2";
    expect(await hit("u1")).toBe("ok");
    const { rows } = await w.db.owner.db.execute<{ key: string }>(sql`select key from rate_limits`);
    expect(JSON.stringify(rows)).not.toContain("192.0.2");
    const plain = createHash("sha256").update("192.0.2.2").digest("hex").slice(0, 32);
    expect(JSON.stringify(rows)).not.toContain(plain);
  });

  it("counts an IPv6 /64 as one address on the demo", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    resetEnvCache();
    const from = (ip: string) => {
      request.ip = ip;
      return hit("u1");
    };
    expect(await from("2001:db8:1:2::1")).toBe("ok");
    expect(await from("2001:0DB8:1:2:ffff::9")).toBe("ok");
    expect(await from("2001:db8:1:2::3")).toBe("rate_limited");
    expect(await from("2001:db8:1:3::1")).toBe("ok");
  });
});
