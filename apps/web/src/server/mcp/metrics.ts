import type { BoardScan, ScanTask } from "@/server/repo/mcp-reads";

const DAY_MS = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const days = (from: Date, to: Date) => round1((to.getTime() - from.getTime()) / DAY_MS);
const mean = (xs: number[]) =>
  xs.length === 0 ? null : round1(xs.reduce((a, b) => a + b, 0) / xs.length);

const doneColumnIds = (scan: BoardScan) =>
  new Set(scan.columns.filter((c) => c.isDone).map((c) => c.id));

export const isDone = (scan: BoardScan, t: ScanTask): boolean =>
  t.completedAt !== null || doneColumnIds(scan).has(t.columnId);

const utcDate = (now: Date) => now.toISOString().slice(0, 10);
export const isOverdue = (scan: BoardScan, t: ScanTask, now: Date): boolean =>
  !isDone(scan, t) && t.dueDate !== null && t.dueDate < utcDate(now);

export const ageDays = (t: ScanTask, now: Date): number => days(t.createdAt, now);

export function boardStats(scan: BoardScan, now: Date) {
  const done = scan.tasks.filter((t) => isDone(scan, t));
  const since = now.getTime() - 7 * DAY_MS;
  const byPriority: Record<string, number> = { low: 0, medium: 0, high: 0, urgent: 0 };
  for (const t of scan.tasks)
    if (!isDone(scan, t)) byPriority[t.priority] = (byPriority[t.priority] ?? 0) + 1;
  return {
    total: scan.tasks.length,
    open: scan.tasks.length - done.length,
    done: done.length,
    overdue: scan.tasks.filter((t) => isOverdue(scan, t, now)).length,
    createdLast7Days: scan.tasks.filter((t) => t.createdAt.getTime() >= since).length,
    completedLast7Days: scan.tasks.filter((t) => t.completedAt && t.completedAt.getTime() >= since)
      .length,
    openByPriority: byPriority,
  };
}

export function columnStats(scan: BoardScan, now: Date) {
  return scan.columns.map((c) => {
    const inColumn = scan.tasks.filter((t) => t.columnId === c.id);
    const ages = inColumn.map((t) => ageDays(t, now));
    return {
      columnId: c.id,
      name: c.name,
      isDone: c.isDone,
      count: inColumn.length,
      oldestAgeDays: ages.length ? Math.max(...ages) : null,
    };
  });
}

export function cycleTimes(scan: BoardScan, now: Date) {
  const open = scan.tasks.filter((t) => !isDone(scan, t));
  const finished = scan.tasks.filter((t) => t.completedAt !== null);
  return {
    openCount: open.length,
    avgOpenAgeDays: mean(open.map((t) => ageDays(t, now))),
    completedCount: finished.length,
    avgCycleDays: mean(finished.map((t) => days(t.createdAt, t.completedAt!))),
  };
}

export function assigneeLoad(scan: BoardScan, now: Date) {
  const groups = new Map<string | null, ScanTask[]>();
  for (const t of scan.tasks) {
    if (isDone(scan, t)) continue;
    const list = groups.get(t.assigneeId) ?? [];
    list.push(t);
    groups.set(t.assigneeId, list);
  }
  return [...groups.entries()]
    .map(([assigneeId, list]) => ({
      assigneeId,
      open: list.length,
      overdue: list.filter((t) => isOverdue(scan, t, now)).length,
      urgentOrHigh: list.filter((t) => t.priority === "urgent" || t.priority === "high").length,
    }))
    .sort((a, b) => b.open - a.open || String(a.assigneeId).localeCompare(String(b.assigneeId)));
}
