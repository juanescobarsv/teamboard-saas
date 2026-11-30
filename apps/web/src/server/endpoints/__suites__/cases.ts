import type { ErrorCode } from "@teamboard/shared/errors";
import type { World } from "./harness";

/**
 * How an endpoint answers a caller from another organization (or no foreign IDs at all):
 * - `not_found`: the call fails with `not_found`.
 * - `empty`: the call succeeds with an empty list, `null` or `false`.
 * - `own_only`: the call takes no foreign IDs; it must succeed (or fail) without ever returning one.
 * - `public`: no session; `check` exercises it through its route handler instead.
 */
export type IsolationExpectation = "not_found" | "empty" | "own_only" | "public";

type CaseBase = {
  /** Valid input built from organization `a`'s IDs (`w.a.*`). Organization `b`'s owner replays it. */
  input: (w: World) => unknown;
  /** Extra assertions for endpoints the generic suites cannot call (public routes). */
  check?: (w: World) => Promise<void>;
};

export type Case = CaseBase &
  (
    | { isolation: Exclude<IsolationExpectation, "own_only"> }
    | {
        isolation: "own_only";
        /**
         * Error codes besides success that are acceptable, for endpoints whose own organization's
         * state (a full plan, the last owner) makes the replayed call fail by design.
         */
        alsoAllow?: ErrorCode[];
      }
  );

export type CaseGroup = { group: string; cases: Record<string, Case> };

/** Default export of every `__cases__/<group>.cases.ts`. */
export function defineCases(group: string, cases: Record<string, Case>): CaseGroup {
  return { group, cases };
}

/** Every `__cases__/*.cases.ts` default export, flattened to endpoint ID -> case. */
export function loadCases(): Map<string, Case & { group: string }> {
  const modules = import.meta.glob<{ default: CaseGroup }>("../__cases__/*.cases.ts", {
    eager: true,
  });
  const out = new Map<string, Case & { group: string }>();
  for (const [file, mod] of Object.entries(modules)) {
    for (const [id, c] of Object.entries(mod.default.cases)) {
      if (out.has(id)) throw new Error(`Duplicate case for "${id}" (${file})`);
      out.set(id, { ...c, group: mod.default.group });
    }
  }
  return out;
}

/** Prints an endpoint x check table (the README quotes it). */
export function printSummary(title: string, columns: string[], rows: string[][]): void {
  const widths = columns.map((c, i) => Math.max(c.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join(" | ");
  process.stdout.write(
    `\n${title}\n${line(columns)}\n${widths.map((w) => "-".repeat(w)).join("-|-")}\n${rows
      .map(line)
      .join("\n")}\n`,
  );
}
