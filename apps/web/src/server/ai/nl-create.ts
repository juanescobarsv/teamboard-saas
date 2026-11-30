import { ReplayMiss } from "@teamboard/shared/errors";
import { TaskDraftSchema, type TaskDraft } from "@teamboard/shared/ai";
import { buildAliasMap, type AliasEntry, type AliasMap } from "./aliases";
import {
  NL_FEATURE,
  NL_MAX_OUTPUT_TOKENS,
  NL_MODEL,
  NL_SYSTEM,
  nlUserPrompt,
  repairPrompt,
} from "./prompts/nl";
import type { LlmProvider, LlmUsage } from "./provider";

/**
 * Sentences with a recording for every seeded organization (`evals/demo.ts`, T33), shown when the
 * replay provider has no answer for the input. Recorded due offsets are re-anchored to today, so a
 * weekday ("due Friday") keeps the offset of the day it was recorded.
 */
export const CURATED_SENTENCES: readonly string[] = [
  "Ship pricing page copy, Mia, due Friday, high priority",
  "Fix the flaky checkout test, urgent, put it in In progress",
  "Blake to review the onboarding copy tomorrow",
  "Draft the release notes in 3 days and move it to Review",
  "Update the status page runbook sometime next week, low priority",
  "Prepare the customer webinar deck for Avery in two weeks",
];

/** What the client receives: aliases resolved to real IDs, due date anchored to today. */
export type ResolvedDraft = {
  title: string;
  description: string | null;
  columnId: string | null;
  assigneeId: string | null;
  priority: "low" | "medium" | "high" | "urgent" | null;
  dueDate: string | null;
  unresolved: string[];
  fallback: boolean;
};

export type DraftOutcome =
  | { status: "ok"; draft: ResolvedDraft }
  | { status: "fallback"; draft: ResolvedDraft }
  | { status: "replay_miss"; draft: ResolvedDraft; curatedSentences: readonly string[] };

export type DraftRun = {
  outcome: DraftOutcome;
  usage?: LlmUsage;
  model?: string;
  latencyMs?: number;
  /** How many provider calls ran (1, or 2 with the repair retry). */
  calls: number;
};

export function addDays(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function plainDraft(sentence: string, extra?: Partial<ResolvedDraft>): ResolvedDraft {
  return {
    title: sentence.trim().slice(0, 200) || "Untitled task",
    description: null,
    columnId: null,
    assigneeId: null,
    priority: null,
    dueDate: null,
    unresolved: [],
    fallback: true,
    ...extra,
  };
}

/** First JSON object in the text (models sometimes wrap it in a code fence). */
export function parseDraftText(
  text: string,
): { ok: true; draft: TaskDraft } | { ok: false; problem: string } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, problem: "no JSON object" };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, problem: "unparsable JSON" };
  }
  const parsed = TaskDraftSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "root"))];
    return { ok: false, problem: `invalid fields: ${paths.slice(0, 5).join(", ")}` };
  }
  return { ok: true, draft: parsed.data };
}

/**
 * Maps a validated model draft to real IDs. An alias outside the allowlist is dropped and listed
 * in `unresolved`; it is never replaced by a guess. The model's own `fallback` flag is ignored.
 */
export function resolveDraft(
  draft: TaskDraft,
  maps: { columns: AliasMap; members: AliasMap },
  today: string,
): ResolvedDraft {
  const unresolved = [...draft.unresolved];
  const resolve = (field: "column" | "assignee", alias: string | null | undefined) => {
    if (!alias) return null;
    const map = field === "column" ? maps.columns : maps.members;
    const id = map.resolve(alias);
    if (id === null) unresolved.push(`${field}:${alias}`);
    return id;
  };
  return {
    title: draft.title,
    description: draft.description ?? null,
    columnId: resolve("column", draft.columnAlias),
    assigneeId: resolve("assignee", draft.assigneeAlias),
    priority: draft.priority ?? null,
    dueDate:
      draft.dueOffsetDays === null || draft.dueOffsetDays === undefined
        ? null
        : addDays(today, draft.dueOffsetDays),
    unresolved: [...new Set(unresolved)].slice(0, 10),
    fallback: false,
  };
}

export type DraftInput = {
  sentence: string;
  today: string;
  columns: AliasEntry[];
  members: AliasEntry[];
  provider: LlmProvider;
  signal?: AbortSignal;
};

/** Builds the prompt (aliases only), calls the provider, validates, repairs once, else falls back. */
export async function runDraft(input: DraftInput): Promise<DraftRun> {
  const columns = buildAliasMap("c", input.columns);
  const members = buildAliasMap("m", input.members);
  const user = nlUserPrompt({ today: input.today, columns, members, sentence: input.sentence });
  const base = {
    feature: NL_FEATURE,
    model: NL_MODEL,
    system: NL_SYSTEM,
    maxOutputTokens: NL_MAX_OUTPUT_TOKENS,
    signal: input.signal,
  };

  let first;
  try {
    first = await input.provider.generate({ ...base, user });
  } catch (err) {
    if (err instanceof ReplayMiss) {
      return {
        calls: 1,
        outcome: {
          status: "replay_miss",
          draft: plainDraft(input.sentence),
          curatedSentences: CURATED_SENTENCES,
        },
      };
    }
    throw err;
  }
  const meta = { usage: first.usage, model: first.model, latencyMs: first.latencyMs };
  const parsed = parseDraftText(first.text);
  if (parsed.ok) {
    return {
      calls: 1,
      ...meta,
      outcome: {
        status: "ok",
        draft: resolveDraft(parsed.draft, { columns, members }, input.today),
      },
    };
  }

  try {
    const second = await input.provider.generate({
      ...base,
      user: repairPrompt(user, parsed.problem),
    });
    const again = parseDraftText(second.text);
    if (again.ok) {
      return {
        calls: 2,
        usage: {
          inputTokens: first.usage.inputTokens + second.usage.inputTokens,
          outputTokens: first.usage.outputTokens + second.usage.outputTokens,
        },
        model: second.model,
        latencyMs: first.latencyMs + second.latencyMs,
        outcome: {
          status: "ok",
          draft: resolveDraft(again.draft, { columns, members }, input.today),
        },
      };
    }
  } catch {
    /* a failed repair is the same as an invalid one: plain draft */
  }
  return { calls: 2, ...meta, outcome: { status: "fallback", draft: plainDraft(input.sentence) } };
}
