import type { ViewTask } from "@teamboard/shared/board";
import { Button } from "@/components/ui";
import { Card } from "./card";

export type ColumnProps = {
  id: string;
  name: string;
  tasks: ViewTask[];
  names: Record<string, string>;
  canCreate: boolean;
  onAdd: (columnId: string) => void;
};

export function Column({ id, name, tasks, names, canCreate, onAdd }: ColumnProps) {
  return (
    <section
      aria-label={name}
      data-testid="board-column"
      data-column-id={id}
      className="flex w-72 shrink-0 flex-col gap-2 rounded-panel border border-border bg-raised p-2"
    >
      <header className="flex items-center justify-between px-1">
        <h3 className="text-[13px] font-medium text-text">{name}</h3>
        <span className="font-mono text-[11px] tabular-nums text-text-2" aria-label={`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`}>
          {tasks.length}
        </span>
      </header>
      <div className="flex flex-col gap-2">
        {tasks.map((t) => (
          <Card key={t.key} task={t} assignee={t.assigneeId ? (names[t.assigneeId] ?? `User ${t.assigneeId.slice(0, 8)}`) : null} />
        ))}
      </div>
      {canCreate && (
        <Button variant="ghost" onClick={() => onAdd(id)}>
          Add task
        </Button>
      )}
    </section>
  );
}
