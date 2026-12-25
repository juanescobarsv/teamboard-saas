import type { z } from "zod";
import {
  AuditDigestModelOutputSchema,
  BottleneckModelOutputSchema,
  TriageModelOutputSchema,
  type AuditDigestItem,
  type BottleneckFinding,
  type ToolEvidence,
  type TriageSuggestion,
} from "@teamboard/shared/agent";
import type { TriageTask } from "@/server/repo/ai-context";
import { stripCitations } from "../citations";

/** The first JSON object in the model's text (models sometimes wrap it in a code fence), validated. */
export function parseFinal<S extends z.ZodType>(text: string, schema: S): z.output<S> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type Validated<T> = { items: T[]; dropped: number; invalid: boolean };

/**
 * Keeps a suggestion only when its task is an open task of this board, its assignee (if any) is a
 * member of this organization, and it changes something. One suggestion per task. The model's
 * output never names a database ID of a task: it names a number, resolved here.
 */
export function validateTriage(
  text: string,
  tasks: readonly TriageTask[],
  memberIds: ReadonlySet<string>,
): Validated<TriageSuggestion> {
  const out = parseFinal(text, TriageModelOutputSchema);
  if (!out) return { items: [], dropped: 0, invalid: true };
  const byNumber = new Map(tasks.map((t) => [t.number, t]));
  const seen = new Set<number>();
  const items: TriageSuggestion[] = [];
  let dropped = 0;
  for (const s of out.suggestions) {
    const task = byNumber.get(s.taskNumber);
    const assigneeId = s.assigneeId ?? task?.assigneeId ?? null;
    const unchanged = task && s.priority === task.priority && assigneeId === task.assigneeId;
    if (
      !task ||
      seen.has(task.number) ||
      unchanged ||
      (s.assigneeId && !memberIds.has(s.assigneeId))
    ) {
      dropped += 1;
      continue;
    }
    seen.add(task.number);
    items.push({
      taskId: task.id,
      taskNumber: task.number,
      title: task.title,
      version: task.version,
      currentPriority: task.priority,
      currentAssigneeId: task.assigneeId,
      priority: s.priority,
      assigneeId,
      reason: s.reason,
    });
  }
  return { items, dropped, invalid: false };
}

/** A finding survives only with at least one of its evidence calls actually recorded and successful. */
export function validateBottlenecks(
  text: string,
  evidence: readonly ToolEvidence[],
): Validated<BottleneckFinding> {
  const out = parseFinal(text, BottleneckModelOutputSchema);
  if (!out) return { items: [], dropped: 0, invalid: true };
  const bySeq = new Map(evidence.filter((e) => e.ok).map((e) => [e.seq, e]));
  const items: BottleneckFinding[] = [];
  let dropped = 0;
  for (const f of out.findings) {
    const proof = [...new Set(f.evidenceSeqs)].flatMap((n) => bySeq.get(n) ?? []);
    if (proof.length === 0) dropped += 1;
    else
      items.push({
        kind: f.kind,
        subject: f.subject,
        summary: f.summary,
        severity: f.severity,
        evidence: proof,
      });
  }
  return { items, dropped, invalid: false };
}

export function parseDigest(text: string): AuditDigestModelOutputItems | null {
  return parseFinal(text, AuditDigestModelOutputSchema)?.items ?? null;
}
type AuditDigestModelOutputItems = z.output<typeof AuditDigestModelOutputSchema>["items"];

/** Strips citations that are not audit events of this organization; an item left with none is dropped. */
export function validateDigest(
  parsed: AuditDigestModelOutputItems,
  existing: ReadonlySet<string>,
): Validated<AuditDigestItem> & { removedCitations: number } {
  const items: AuditDigestItem[] = [];
  let dropped = 0;
  let removedCitations = 0;
  for (const item of parsed) {
    const res = stripCitations(item, existing);
    removedCitations += res.removed.length;
    if (res.item.citations.length === 0) dropped += 1;
    else items.push({ kind: res.item.kind, text: res.item.text, citations: res.item.citations });
  }
  return { items, dropped, invalid: false, removedCitations };
}
