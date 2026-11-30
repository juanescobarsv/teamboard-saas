import { describe, expect, it } from "vitest";
import { SummaryItemSchema, TaskDraftSchema } from "./ai.js";

describe("TaskDraftSchema", () => {
  it("accepts a minimal draft and fills defaults", () => {
    const d = TaskDraftSchema.parse({ title: "  Ship it " });
    expect(d).toMatchObject({ title: "Ship it", unresolved: [], fallback: false });
  });
  it("rejects database-looking ids as aliases and empty titles", () => {
    expect(TaskDraftSchema.safeParse({ title: "x", assigneeAlias: "u_8f2c" }).success).toBe(false);
    expect(TaskDraftSchema.safeParse({ title: " " }).success).toBe(false);
  });
});

describe("SummaryItemSchema", () => {
  it("requires task-number citations", () => {
    expect(SummaryItemSchema.parse({ text: "Done", citations: ["T17"] }).kind).toBe("highlight");
    expect(SummaryItemSchema.safeParse({ text: "Done", citations: ["17"] }).success).toBe(false);
  });
});
