/**
 * CI replay of the committed agent runs (no model, no database): every run's stored answer and
 * tool calls are scored again with the current dataset, product validators and scorers, and must
 * give the committed per-run scores, aggregates, confidence intervals and totals.
 */
import { describe, expect, it } from "vitest";
import { loadAgentDataset } from "./dataset";
import { readAgentResults } from "./results";
import { summarize } from "./run";
import { scoreRun } from "./scorers";

const dataset = loadAgentDataset();
const cases = new Map([...dataset.cases.dev, ...dataset.cases.heldout].map((c) => [c.id, c]));
const committed = readAgentResults();

describe("committed agent eval results", () => {
  it("include a held-out run", () => {
    expect(committed.some((r) => r.result.split === "heldout")).toBe(true);
  });

  it.each(committed.map((r) => [r.file, r.result] as const))(
    "%s re-scores to the committed numbers",
    (_f, result) => {
      expect(result.datasetHash).toBe(dataset.hashes[result.split]);
      const rescored = result.runs.map((r) => {
        const c = cases.get(r.caseId);
        expect(c, r.caseId).toBeDefined();
        expect(c!.id.includes(result.split === "dev" ? "-dev-" : "-ho-")).toBe(true);
        return r.error === null
          ? {
              ...r,
              scores: scoreRun(c!, { text: r.text ?? "", calls: r.calls, changed: r.changed }),
            }
          : r;
      });
      expect(rescored.map((r) => r.scores)).toEqual(result.runs.map((r) => r.scores));
      const { features, totals } = summarize(rescored);
      expect(features).toEqual(result.features);
      expect({ ...totals, planned: result.totals.planned }).toEqual(result.totals);
      expect(result.budget.consumed).toBe(result.runs.length);
    },
  );
});
