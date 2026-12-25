"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useEffect, useRef, type ReactNode } from "react";
import type { BoardStore } from "./board-store";
import { dropIndexOnCard, positionAt } from "./keyboard";

const CARD = "card:";
const COLUMN = "column:";

/** The dragged card is also a drop target; ignore it so the card underneath wins. */
const collisionDetection: CollisionDetection = (args) => {
  const others = {
    ...args,
    droppableContainers: args.droppableContainers.filter((c) => c.id !== args.active?.id),
  };
  const hits = pointerWithin(others);
  return hits.length > 0 ? hits : rectIntersection(others);
};

type Props = {
  store: BoardStore;
  columns: { id: string; name: string }[];
  onAnnounce: (message: string) => void;
  children: ReactNode;
};

/** Loaded on demand (see `DndLayer`). Owns the DndContext, sensors, announcements and the drop handler. */
export default function DndKitLayer({ store, columns, onAnnounce, children }: Props) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const titleOf = (id: unknown) =>
    store.getView().tasks.find((t) => `${CARD}${t.id}` === id)?.title ?? "task";
  const targetOf = (id: unknown): string => {
    const s = String(id);
    if (s.startsWith(COLUMN))
      return columns.find((c) => `${COLUMN}${c.id}` === s)?.name ?? "column";
    const t = store.getView().tasks.find((x) => `${CARD}${x.id}` === s);
    return columns.find((c) => c.id === t?.columnId)?.name ?? "column";
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${titleOf(active.id)} is over ${targetOf(over.id)}.`
        : `${titleOf(active.id)} is not over a column.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${titleOf(active.id)} in ${targetOf(over.id)}.`
        : `${titleOf(active.id)} was dropped outside a column.`,
    onDragCancel: ({ active }) => `Move of ${titleOf(active.id)} cancelled.`,
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over) return;
    const taskId = String(active.id).slice(CARD.length);
    const tasks = store.getView().tasks;
    const overId = String(over.id);
    let target: { toColumnId: string; index: number } | null;
    if (overId.startsWith(COLUMN)) {
      const toColumnId = overId.slice(COLUMN.length);
      target = {
        toColumnId,
        index: tasks.filter((t) => t.columnId === toColumnId && t.id !== taskId).length,
      };
    } else {
      target = dropIndexOnCard(tasks, taskId, overId.slice(CARD.length));
    }
    if (!target) return;
    const position = positionAt(tasks, taskId, target.toColumnId, target.index);
    const task = tasks.find((t) => t.id === taskId);
    if (task && task.columnId === target.toColumnId && task.position === position) return;
    onAnnounce(`Moved ${titleOf(active.id)} to ${targetOf(`${COLUMN}${target.toColumnId}`)}.`);
    void store.dispatch({
      mutationId: crypto.randomUUID(),
      op: { kind: "move", taskId, toColumnId: target.toColumnId, position },
    });
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      accessibility={{ announcements }}
      onDragEnd={onDragEnd}
    >
      {children}
    </DndContext>
  );
}

/** Drag handle for one card. Also registers the whole card as a drop target. At least 44 px on mobile. */
export function DragHandle({ taskId, title }: { taskId: string; title: string }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } =
    useDraggable({ id: `${CARD}${taskId}` });
  const drop = useDroppable({ id: `${CARD}${taskId}` });
  const button = useRef<HTMLButtonElement | null>(null);
  // The whole card is the draggable and the drop target; the button only activates the drag.
  useEffect(() => {
    const card = button.current?.closest<HTMLElement>("[data-task-id]") ?? null;
    setNodeRef(card);
    drop.setNodeRef(card);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setNodeRef functions are stable per id
  }, [taskId]);
  useEffect(() => {
    const card = button.current?.closest<HTMLElement>("[data-task-id]");
    if (!card) return;
    card.style.transform = transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : "";
    card.style.zIndex = isDragging ? "30" : "";
    card.style.position = isDragging ? "relative" : "";
    card.style.opacity = isDragging ? "0.85" : "";
  }, [transform, isDragging]);
  return (
    <button
      type="button"
      ref={(n) => {
        button.current = n;
        setActivatorNodeRef(n);
      }}
      aria-label={`Move task ${title}`}
      data-testid="drag-handle"
      data-dragging={isDragging || undefined}
      className="-m-1 inline-flex min-h-11 min-w-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-text-3 hover:bg-raised hover:text-text focus-visible:outline-2 focus-visible:outline-accent md:min-h-6 md:min-w-6"
      {...attributes}
      {...listeners}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        {[4, 8, 12].flatMap((y) =>
          [5, 11].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />),
        )}
      </svg>
    </button>
  );
}

/** Makes a column body a drop target for dropping at the end (or into an empty column). */
export function DropColumn({ columnId, children }: { columnId: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${COLUMN}${columnId}` });
  return (
    <div
      ref={setNodeRef}
      data-over={isOver || undefined}
      className="flex min-h-11 flex-col gap-2 rounded-control transition-colors motion-reduce:transition-none data-[over]:bg-accent/10"
    >
      {children}
    </div>
  );
}
