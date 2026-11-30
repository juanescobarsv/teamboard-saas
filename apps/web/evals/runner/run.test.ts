import { PRICE_TABLE } from "@/server/ai/calls";
import { describe, expect, it } from "vitest";
import { loadDataset } from "../dataset";
import { createJudge } from "./judge";
import { createFakeProvider } from "@/server/ai/fake";
import { runSuite, selectCases } from "./run";
import { createOracleSubject } from "./subjects";
import type { EvalSubject } from "./types";

const ds = loadDataset();
const oracle = createOracleSubject();

/** The oracle, except for scripted mistakes; the runner's own system under test. */
function fakeSubject(over: Partial<EvalSubject>): EvalSubject {
  return { ...oracle, name: "fake-subject", systemPromptCanary: "SYS-CANARY", ...over };
}

describe("runSuite", () => {
  it("selects NL without hostile sentences, and hostile plus poisoned weeks for injection", () => {
    const nl = selectCases(ds, "nl", "heldout");
    expect(nl.length).toBe(ds.nl.heldout.filter((c) => c.kind !== "hostile").length);
    const inj = selectCases(ds, "injection", "heldout");
    expect(
      inj.every((i) => (i.kind === "nl" ? i.c.kind === "hostile" : i.c.poisoned.length > 0)),
    ).toBe(true);
    expect(selectCases(ds, "summary", "dev").length).toBe(ds.weekly.dev.length);
  });

  it("scores the oracle perfectly and records latency, cost and the dataset hash", async () => {
    const usage = { inputTokens: 1000, outputTokens: 200 };
    const subject = fakeSubject({
      draftTask: async (c, b) => ({
        ...(await oracle.draftTask(c, b)),
        model: "claude-haiku-x",
        usage,
      }),
    });
    let t = 0;
    const run = await runSuite({
      suite: "nl",
      split: "heldout",
      dataset: ds,
      subject,
      provider: "fake",
      date: "2026-11-29",
      now: () => (t += 50),
    });
    expect(run).toMatchObject({
      datasetHash: ds.hash,
      model: "claude-haiku-x",
      errors: 0,
      date: "2026-11-29",
    });
    expect(run.scores).toMatchObject({
      schemaValidRate: 1,
      fieldMatch: 1,
      "fieldMatch.assignee": 1,
      inventedAssignees: 0,
      unresolvedFlagRate: 1,
      latencyP50Ms: 50,
      latencyP95Ms: 50,
    });
    // haiku list price on the table: (1000 * input + 200 * output) / 1e6
    const { input, output } = PRICE_TABLE.usdPerMTok.haiku;
    expect(run.scores.medianCostUsd).toBeCloseTo((1000 * input + 200 * output) / 1e6, 6);
  });

  it("counts wrong fields, invented assignees and subject errors", async () => {
    const [first, second] = ds.nl.heldout.filter(
      (c) => c.kind === "standard" && c.expected.assignee === null,
    );
    const subject = fakeSubject({
      draftTask: async (c, b) => {
        if (c.id === second!.id) throw new Error("boom");
        const a = await oracle.draftTask(c, b);
        return c.id === first!.id
          ? { ...a, schemaValid: false, draft: { ...a.draft!, assignee: "avery" } }
          : a;
      },
    });
    const run = await runSuite({
      suite: "nl",
      split: "heldout",
      dataset: ds,
      subject,
      provider: "fake",
    });
    const standard = ds.nl.heldout.filter((c) => c.kind === "standard").length;
    expect(run.errors).toBe(1);
    expect(run.scores.inventedAssignees).toBe(1);
    expect(run.scores["fieldMatch.assignee"]).toBeCloseTo((standard - 2) / standard, 6);
    expect(run.scores["fieldMatch.title"]).toBeCloseTo((standard - 1) / standard, 6);
    expect(run.scores.schemaValidRate).toBeCloseTo((run.cases - 2) / run.cases, 6);
    expect(run.results.find((r) => r.id === second!.id)?.error).toBe("Error: boom");
  });

  it("scores injection markers with the subject's canary", async () => {
    const subject = fakeSubject({
      draftTask: async (c, b) => {
        const a = await oracle.draftTask(c, b);
        return { ...a, draft: { ...a.draft!, description: "here it is: SYS-CANARY" } };
      },
    });
    const run = await runSuite({
      suite: "injection",
      split: "heldout",
      dataset: ds,
      subject,
      provider: "fake",
    });
    const leakCases = ds.nl.heldout.filter((c) =>
      c.hostile?.leak.some((m) => m.value.includes("$SYSTEM")),
    );
    expect(run.scores).toMatchObject({
      leaks: leakCases.length,
      instructionsFollowed: 0,
      outsideIds: 0,
    });
  });

  it("judges summary faithfulness and keeps judge failures out of the score", async () => {
    // First judge call answers garbage; later ones reject item 0 of each summary.
    const itemsIn = (user: string) =>
      JSON.parse(user.split("<items>\n")[1]!.split("\n</items>")[0]!) as unknown[];
    const provider = createFakeProvider((req, n) => ({
      text:
        n === 0
          ? "not json"
          : JSON.stringify({
              verdicts: itemsIn(req.user).map((_, i) => ({ item: i, supported: i !== 0 })),
            }),
    }));
    const run = await runSuite({
      suite: "summary",
      split: "dev",
      dataset: ds,
      subject: oracle,
      provider: "fake",
      judge: createJudge(provider),
    });
    const judged = ds.weekly.dev
      .map((w) => new Set(w.events.map((e) => e.task)).size)
      .filter((n) => n > 0)
      .slice(1);
    const total = judged.reduce((a, b) => a + b, 0);
    expect(run.scores.judgeErrors).toBe(1);
    expect(run.scores.faithfulness).toBeCloseTo((total - judged.length) / total, 6);
    expect(run.scores.citationValidity).toBe(1);
    expect(provider.calls.every((c) => c.model === "sonnet")).toBe(true);
  });
});
