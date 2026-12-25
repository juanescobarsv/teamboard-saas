"use client";

import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { useShortcut } from "@/lib/shortcuts";
import type { BoardStore } from "./board-store";
import { focusCard, moveFocus } from "./focus";
import { FOCUS_KEYS, MOVE_KEYS, planMove, type Dir } from "./keyboard";

// The drag layer (dnd-kit) is only downloaded for roles that may move tasks.
const DndKitLayer = lazy(() => import("./dnd-kit-layer"));

export type DndLayerProps = {
  store: BoardStore;
  columns: { id: string; name: string }[];
  canMove: boolean;
  children: ReactNode;
};

function Key({
  keys,
  description,
  run,
}: {
  keys: string;
  description?: string;
  run: () => boolean;
}) {
  useShortcut(keys, run, { description });
  return null;
}

/**
 * Keyboard navigation for every role, and drag and drop plus keyboard moves for roles with `task:move`.
 * Moves are optimistic through `store.dispatch`; a rejection rolls back and the host toasts the reason.
 */
export function DndLayer({ store, columns, canMove, children }: DndLayerProps) {
  const root = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");

  function currentTaskId(): string | null {
    return document.activeElement?.closest<HTMLElement>("[data-task-id]")?.dataset.taskId ?? null;
  }

  function moveTask(taskId: string, dir: Dir): boolean {
    const plan = planMove(
      store.getView().tasks,
      columns.map((c) => c.id),
      taskId,
      dir,
    );
    if (!plan) return false;
    const column = columns.find((c) => c.id === plan.toColumnId)?.name ?? "column";
    setMessage(`Moved to ${column}, position ${plan.index + 1}.`);
    void store.dispatch({
      mutationId: crypto.randomUUID(),
      op: { kind: "move", taskId, toColumnId: plan.toColumnId, position: plan.position },
    });
    setTimeout(() => root.current && focusCard(root.current, taskId), 0);
    return true;
  }

  const content = canMove ? (
    <Suspense fallback={children}>
      <DndKitLayer store={store} columns={columns} onAnnounce={setMessage}>
        {children}
      </DndKitLayer>
    </Suspense>
  ) : (
    children
  );
  return (
    <div ref={root}>
      {FOCUS_KEYS.map((k) => (
        <Key
          key={k.keys}
          keys={k.keys}
          description={k.description}
          run={() =>
            root.current ? moveFocus(root.current, document.activeElement, k.dir) : false
          }
        />
      ))}
      {MOVE_KEYS.map((k) => (
        <Key
          key={k.keys}
          keys={k.keys}
          description={canMove ? k.description : undefined}
          run={() => {
            const id = currentTaskId();
            return canMove && id ? moveTask(id, k.dir) : false;
          }}
        />
      ))}
      {content}
      <p role="status" aria-live="polite" className="sr-only" data-testid="move-announcer">
        {message}
      </p>
    </div>
  );
}
