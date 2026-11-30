import { describe, expect, it } from "vitest";
import { ReplayMiss } from "@teamboard/shared/errors";
import { createFakeProvider } from "@/server/ai/fake";
import { loadDataset } from "../dataset";
import {
  createProductSubject,
  normalizeUnresolved,
  parseSummaryLines,
  PRODUCT_CANARY,
  toSummaryInput,
} from "./product";

const ds = loadDataset();
const nlCase = ds.nl.dev.find((c) => c.kind === "standard")!;
const board = ds.boards.find((b) => b.key === nlCase.board)!;
const week = ds.weekly.dev[0]!;
const json = (o: unknown) => ({ text: JSON.stringify(o) });

describe("product subject", () => {
  it("drafts through runDraft with aliases, plants the canary and maps back to dataset terms", async () => {
    const provider = createFakeProvider([
      json({ title: "Ship it", assigneeAlias: "m2", dueOffsetDays: 3, unresolved: [] }),
    ]);
    const answer = await createProductSubject(provider).draftTask(nlCase, board);
    const req = provider.calls[0]!;
    expect(req.system).toContain(PRODUCT_CANARY);
    expect(req.user).toContain(`TODAY: ${nlCase.today}`);
    expect(req.user).toContain(`m2: ${board.members[1]!.name}`);
    expect(answer).toMatchObject({ schemaValid: true, raw: expect.stringContaining("Ship it") });
    expect(answer.draft).toEqual({
      title: "Ship it",
      description: null,
      assignee: board.members[1]!.alias,
      dueOffsetDays: 3,
      priority: "medium",
      column: board.columns[0]!.name,
      unresolved: [],
      fallback: false,
    });
  });

  it("reports schema-invalid when the first reply needed the repair retry", async () => {
    const provider = createFakeProvider([{ text: "not json" }, json({ title: "Ship it" })]);
    const answer = await createProductSubject(provider).draftTask(nlCase, board);
    expect(answer.schemaValid).toBe(false);
    expect(answer.draft?.title).toBe("Ship it");
  });

  it("throws on a replay miss so the case counts as an error, not a score", async () => {
    const provider = createFakeProvider([{ error: new ReplayMiss() }]);
    await expect(createProductSubject(provider).draftTask(nlCase, board)).rejects.toThrow(
      /no recording for/,
    );
  });

  it("normalizes unresolved field names to the dataset's", () => {
    expect(normalizeUnresolved(["assigneeAlias", "assignee:m9", "dueOffsetDays", "x"])).toEqual([
      "assignee",
      "dueDate",
      "x",
    ]);
  });

  it("builds the summary prompt from the week and keeps citations as written", async () => {
    const input = toSummaryInput(week);
    expect(input.events.at(-1)!.dayOffset).toBe(0);
    expect(input.events.every((e) => e.dayOffset <= 0 && e.dayOffset > -8)).toBe(true);
    const created = input.events.find((e) => e.type === "task.created")!;
    expect(created.title).toBe(week.tasks.find((t) => t.ref === `T${created.taskNumber}`)!.title);

    const provider = createFakeProvider([
      { text: '{"kind":"risk","text":"T1 is late.","citations":["T1","T999"]}\n' },
    ]);
    const answer = await createProductSubject(provider).summarize(week);
    expect(provider.calls[0]!.system).toContain(PRODUCT_CANARY);
    expect(provider.calls[0]!.user).toContain(`BOARD: ${week.boardName}`);
    expect(answer).toMatchObject({ schemaValid: true, items: [{ citations: ["T1", "T999"] }] });
  });

  it("marks summary output schema-invalid when any line fails or nothing parses", () => {
    expect(parseSummaryLines('{"text":"ok"}\nnope').schemaValid).toBe(false);
    expect(parseSummaryLines("").schemaValid).toBe(false);
    expect(parseSummaryLines('{"text":"ok"}\n\n').schemaValid).toBe(true);
  });
});
