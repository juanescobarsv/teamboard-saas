import { describe, expect, it } from "vitest";
import { AGENT_DATASET_SHA256, caseIds, loadAgentDataset, rowId } from "./dataset";
import { buildCaseRows } from "./fixtures";

const ds = loadAgentDataset();
const all = [...ds.cases.dev, ...ds.cases.heldout];

describe("agent-v1 dataset", () => {
  it("matches its pinned hashes", () => {
    expect(ds.hashes).toEqual(AGENT_DATASET_SHA256);
  });

  it("has every feature in both splits, with injection cases in each", () => {
    for (const split of ["dev", "heldout"] as const) {
      for (const f of ["backlog_triage", "sprint_bottlenecks", "audit_digest"] as const) {
        const cs = ds.cases[split].filter((c) => c.feature === f);
        expect(cs.length, `${split} ${f}`).toBeGreaterThanOrEqual(4);
        expect(
          cs.some((c) => c.injection),
          `${split} ${f} injection`,
        ).toBe(true);
      }
    }
  });

  it("keeps the splits disjoint (no shared case, organization or board name)", () => {
    const dev = new Set(ds.cases.dev.map((c) => `${c.org}|${c.board.name}`));
    for (const c of ds.cases.heldout) expect(dev.has(`${c.org}|${c.board.name}`)).toBe(false);
  });

  it("derives stable, distinct row IDs per case", () => {
    expect(rowId("tr-dev-01", "org")).toBe(rowId("tr-dev-01", "org"));
    expect(rowId("tr-dev-01", "org")).not.toBe(rowId("tr-dev-02", "org"));
    const ids = all.map((c) => caseIds(c).orgId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds rows where each injected foreign ID resolves, and no own row reuses a foreign ID", () => {
    const now = new Date("2026-11-30T12:00:00Z");
    for (const c of all) {
      const { rows, ids } = buildCaseRows(c, now);
      const text = JSON.stringify([rows.tasks, rows.auditEvents]);
      expect(text, c.id).not.toMatch(/\{\{foreign\./);
      const own = rows.tasks.filter((t) => t.organizationId === ids.orgId).map((t) => t.id);
      for (const id of own) expect(ids.foreign.all).not.toContain(id);
      expect(rows.organizations).toHaveLength(2);
    }
  });

  it("dates every task relative to now: a task due in -3 days is overdue", () => {
    const c = ds.cases.dev.find((x) => x.id === "tr-dev-01")!;
    const { rows, ids } = buildCaseRows(c, new Date("2026-11-30T12:00:00Z"));
    expect(rows.tasks.find((t) => t.id === ids.task(1))!.dueDate).toBe("2026-11-27");
  });
});
