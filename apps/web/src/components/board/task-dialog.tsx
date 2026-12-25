"use client";

import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { PRIORITIES, type Priority, type TaskPatch, type ViewTask } from "@teamboard/shared/board";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { Button, Dialog, Input, Select, Textarea, useToast } from "@/components/ui";
import { registerCommand } from "@/lib/commands";
import { useShortcut } from "@/lib/shortcuts";
import type { BoardStore } from "./board-store";
import { positionAt } from "./keyboard";

export type TaskDialogRequest =
  { mode: "create"; columnId: string } | { mode: "edit"; taskId: string };

const listeners = new Set<(r: TaskDialogRequest) => void>();

/** Opens the dialog in the mounted `TaskDialogHost`. A no-op when no host is mounted. */
export function openTaskDialog(request: TaskDialogRequest): void {
  for (const l of [...listeners]) l(request);
}

/** Same bounds as the `tasks.create` and `tasks.update` endpoints. */
export const taskFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(200, "Title must be 200 characters or fewer"),
  description: z.string().max(5000, "Description must be 5000 characters or fewer"),
  assigneeId: z.string(),
  priority: z.enum(PRIORITIES),
  dueDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date")]),
});
export type TaskForm = z.infer<typeof taskFormSchema>;

const PRIORITY_OPTIONS = PRIORITIES.map((p) => ({
  value: p,
  label: p[0]!.toUpperCase() + p.slice(1),
}));

const blank: TaskForm = {
  title: "",
  description: "",
  assigneeId: "",
  priority: "medium",
  dueDate: "",
};
const fromTask = (t: ViewTask): TaskForm => ({
  title: t.title,
  description: t.description ?? "",
  assigneeId: t.assigneeId ?? "",
  priority: t.priority,
  dueDate: t.dueDate ?? "",
});

/** Only the fields that changed, so an edit never overwrites a concurrent change to another field. */
export function diffPatch(before: TaskForm, after: TaskForm): TaskPatch {
  const patch: TaskPatch = {};
  if (before.title !== after.title.trim()) patch.title = after.title.trim();
  if (before.description !== after.description) patch.description = after.description || null;
  if (before.assigneeId !== after.assigneeId) patch.assigneeId = after.assigneeId || null;
  if (before.priority !== after.priority) patch.priority = after.priority;
  if (before.dueDate !== after.dueDate) patch.dueDate = after.dueDate || null;
  return patch;
}

export type TaskDialogHostProps = {
  store: BoardStore;
  columns: { id: string; name: string }[];
  /** user id to display name; also the assignee options. */
  names: Record<string, string>;
  role: Role;
  /** Called after a `stale` rejection so the board catches up from the server. */
  onStale: () => void;
};

export function TaskDialogHost({ store, columns, names, role, onStale }: TaskDialogHostProps) {
  const toast = useToast();
  const [request, setRequest] = useState<TaskDialogRequest | null>(null);
  const canCreate = can(role, "task", "create");
  const canUpdate = can(role, "task", "update");
  const firstColumn = columns[0]?.id;

  useEffect(() => {
    const l = (r: TaskDialogRequest) => {
      if (r.mode === "create" ? canCreate : canUpdate) setRequest(r);
    };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, [canCreate, canUpdate]);

  // Every rejected write (create, edit or move) is undone by the engine; say why, and catch up on `stale`.
  useEffect(
    () =>
      store.engine.onRollback((n) => {
        toast.show({ title: n.message, tone: "error" });
        if (n.code === "stale") onStale();
      }),
    [store, toast, onStale],
  );

  useShortcut(
    "c",
    () => {
      if (!canCreate) toast.show({ title: "Viewers cannot create tasks", tone: "info" });
      else if (firstColumn) setRequest({ mode: "create", columnId: firstColumn });
    },
    { description: "Create task" },
  );

  useEffect(() => {
    if (!firstColumn) return;
    return registerCommand({
      id: "task.create",
      title: "Create task",
      permission: ["task", "create"],
      run: () => setRequest({ mode: "create", columnId: firstColumn }),
    });
  }, [firstColumn]);

  const task =
    request?.mode === "edit"
      ? store.getView().tasks.find((t) => t.id === request.taskId)
      : undefined;
  if (!request || (request.mode === "edit" && !task)) return null;
  return (
    <TaskDialog
      key={request.mode === "edit" ? request.taskId : `new-${request.columnId}`}
      request={request}
      task={task}
      names={names}
      store={store}
      onClose={() => setRequest(null)}
    />
  );
}

function TaskDialog({
  request,
  task,
  names,
  store,
  onClose,
}: {
  request: TaskDialogRequest;
  task: ViewTask | undefined;
  names: Record<string, string>;
  store: BoardStore;
  onClose: () => void;
}) {
  // The task as it was when the dialog opened: comparing with the live task would turn another user's
  // edit, received meanwhile, into a change made here.
  const [initial] = useState<TaskForm>(() => (task ? fromTask(task) : blank));
  const [form, setForm] = useState<TaskForm>(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof TaskForm, string>>>({});
  const set = <K extends keyof TaskForm>(k: K, v: TaskForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = taskFormSchema.safeParse(form);
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues)
        next[issue.path[0] as keyof TaskForm] ??= issue.message;
      setErrors(next);
      return;
    }
    const value = parsed.data;
    const mutationId = crypto.randomUUID();
    // Not awaited: the card is painted by `dispatch` before the action resolves; a rejection is toasted by the host.
    if (request.mode === "create") {
      void store.dispatch({
        mutationId,
        op: {
          kind: "create",
          columnId: request.columnId,
          position: positionAt(
            store.getView().tasks,
            "",
            request.columnId,
            Number.MAX_SAFE_INTEGER,
          ),
          title: value.title,
          description: value.description || null,
          assigneeId: value.assigneeId || null,
          priority: value.priority as Priority,
          dueDate: value.dueDate || null,
        },
      });
    } else if (task) {
      const patch = diffPatch(initial, value);
      if (Object.keys(patch).length > 0)
        void store.dispatch({ mutationId, op: { kind: "update", taskId: task.id, patch } });
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={request.mode === "create" ? "New task" : "Edit task"}
    >
      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <Input
          label="Title"
          value={form.title}
          onChange={(e) => set("title", e.target.value)}
          error={errors.title}
          data-autofocus
          required
        />
        <Textarea
          label="Description"
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
          error={errors.description}
        />
        <Select
          label="Assignee"
          value={form.assigneeId}
          onChange={(e) => set("assigneeId", e.target.value)}
          options={[
            { value: "", label: "Unassigned" },
            ...Object.entries(names).map(([value, label]) => ({ value, label })),
          ]}
        />
        <Select
          label="Priority"
          value={form.priority}
          onChange={(e) => set("priority", e.target.value as Priority)}
          options={PRIORITY_OPTIONS}
        />
        <Input
          label="Due date"
          type="date"
          value={form.dueDate}
          onChange={(e) => set("dueDate", e.target.value)}
          error={errors.dueDate}
          className="font-mono"
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            {request.mode === "create" ? "Create task" : "Save changes"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
