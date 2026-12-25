"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { createTask, loadSnapshot, moveTask, updateTask } from "@/app/_actions/tasks";
import { useToast } from "@/components/ui";
import { AiHost, type AiConfig } from "@/components/ai/ai-host";
import { Column } from "./column";
import {
  createBoardStore,
  snapshotToState,
  useBoardView,
  type SnapshotData,
  type TaskActions,
} from "./board-store";
import { DndLayer } from "./dnd-layer";
import { ConnectionStatus } from "./status";
import { TaskDialogHost, openTaskDialog } from "./task-dialog";
import { Toolbar } from "./toolbar";
import { useBoardSync } from "./use-board-sync";

type SnapshotResult = { ok: true; data: SnapshotData } | { ok: false };

export type BoardProps = {
  boardId: string;
  columns: { id: string; name: string }[];
  snapshot: SnapshotData;
  role: Role;
  names: Record<string, string>;
  /** Server-rendered activity feed. */
  activity: ReactNode;
  /** AI mode and curated sentences; omit to hide the AI commands. */
  ai?: AiConfig;
  /** Tests inject fakes; production uses the server actions. */
  actions?: TaskActions;
  loadSnapshotAction?: (input: { boardId: string }) => Promise<SnapshotResult>;
};

const ACTIONS: TaskActions = {
  create: (i) => createTask(i),
  update: (i) => updateTask(i),
  move: (i) => moveTask(i),
};

export function Board({
  boardId,
  columns,
  snapshot,
  role,
  names,
  activity,
  ai,
  actions,
  loadSnapshotAction,
}: BoardProps) {
  const router = useRouter();
  const toast = useToast();
  // The store owns the engine; useState keeps both stable across renders.
  const [store] = useState(() =>
    createBoardStore({ boardId, initial: snapshotToState(snapshot), actions: actions ?? ACTIONS }),
  );
  const view = useBoardView(store);

  const status = useBoardSync({
    boardId,
    engine: store.engine,
    loadSnapshot: async () => {
      const load =
        loadSnapshotAction ??
        ((i: { boardId: string }) => loadSnapshot(i) as Promise<SnapshotResult>);
      const res = await load({ boardId });
      if (!res.ok) throw new Error("snapshot failed");
      return snapshotToState(res.data);
    },
    onAccessLost: () => {
      toast.show({ title: "You no longer have access to that board.", tone: "error" });
      router.replace("/boards");
    },
  });

  const byColumn = useMemo(() => {
    const map = new Map<string, typeof view.tasks>();
    for (const c of columns) map.set(c.id, []);
    for (const t of view.tasks) map.get(t.columnId)?.push(t);
    return map;
  }, [view, columns]);

  const canCreate = can(role, "task", "create");
  const canMove = can(role, "task", "move");
  const canUpdate = can(role, "task", "update");
  const catchUp = useCallback(async () => {
    const load =
      loadSnapshotAction ??
      ((i: { boardId: string }) => loadSnapshot(i) as Promise<SnapshotResult>);
    const res = await load({ boardId });
    if (res.ok) store.engine.resetTo(snapshotToState(res.data));
  }, [boardId, loadSnapshotAction, store]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text">{view.name}</h2>
        <div className="flex items-center gap-2">
          <Toolbar
            role={role}
            onNew={() => columns[0] && openTaskDialog({ mode: "create", columnId: columns[0].id })}
          />
          <ConnectionStatus status={status} />
        </div>
      </div>
      {ai && (
        <AiHost
          boardId={boardId}
          store={store}
          columns={columns}
          names={names}
          role={role}
          ai={ai}
        />
      )}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 overflow-x-auto pb-2">
          <DndLayer store={store} columns={columns} canMove={canMove}>
            <div className="flex gap-3">
              {columns.map((c) => (
                <Column
                  key={c.id}
                  id={c.id}
                  name={c.name}
                  tasks={byColumn.get(c.id) ?? []}
                  names={names}
                  canCreate={canCreate}
                  onAdd={(columnId) => openTaskDialog({ mode: "create", columnId })}
                  onOpen={
                    canUpdate ? (taskId) => openTaskDialog({ mode: "edit", taskId }) : undefined
                  }
                  canMove={canMove}
                />
              ))}
            </div>
          </DndLayer>
        </div>
        <aside className="w-full shrink-0 lg:w-72">{activity}</aside>
      </div>
      <TaskDialogHost
        store={store}
        columns={columns}
        names={names}
        role={role}
        onStale={() => void catchUp().catch(() => undefined)}
      />
    </div>
  );
}
