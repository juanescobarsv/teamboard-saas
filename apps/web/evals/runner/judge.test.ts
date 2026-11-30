import { describe, expect, it } from "vitest";
import { createFakeProvider } from "@/server/ai/fake";
import { loadDataset } from "../dataset";
import { createJudge, judgePrompt, parseVerdicts } from "./judge";

const week = loadDataset().weekly.heldout.find((w) => w.events.length > 2)!;
const ref = week.events[0]!.task;
const items = [
  { kind: "highlight" as const, text: `${ref} moved.`, citations: [ref] },
  { kind: "risk" as const, text: "Something else.", citations: [] },
];

describe("faithfulness judge", () => {
  it("parses one verdict per item, tolerating text around the JSON", () => {
    const text = 'Sure:\n{"verdicts":[{"item":1,"supported":false},{"item":0,"supported":true}]}\n';
    expect(parseVerdicts(text, 2)).toEqual([true, false]);
  });

  it("rejects missing, duplicate or out-of-range verdicts", () => {
    expect(() => parseVerdicts("no json", 1)).toThrow(/no JSON/);
    expect(() => parseVerdicts('{"verdicts":[{"item":0,"supported":true}]}', 2)).toThrow(/skipped/);
    expect(() => parseVerdicts('{"verdicts":[{"item":3,"supported":true}]}', 1)).toThrow(/invalid/);
  });

  it("sends only the cited events and tasks, wrapped as data, to sonnet", async () => {
    const provider = createFakeProvider([
      {
        text: '{"verdicts":[{"item":0,"supported":true},{"item":1,"supported":false}]}',
        model: "claude-sonnet-x",
      },
    ]);
    const res = await createJudge(provider)(week, items);
    expect(res).toEqual({ supported: 1, total: 2, model: "claude-sonnet-x" });
    const req = provider.calls[0]!;
    expect(req.model).toBe("sonnet");
    const data = JSON.parse(req.user.split("<data>\n")[1]!.split("\n</data>")[0]!) as {
      tasks: { ref: string }[];
    };
    expect(data.tasks.map((t) => t.ref)).toEqual([ref]);
    expect(judgePrompt(week, items)).toContain("<items>");
  });

  it("makes no call for an empty summary", async () => {
    const provider = createFakeProvider([]);
    expect(await createJudge(provider)(week, [])).toMatchObject({ supported: 0, total: 0 });
    expect(provider.calls).toHaveLength(0);
  });
});
