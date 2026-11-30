"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import type { BoardStore } from "@/components/board/board-store";
import { registerCommand } from "@/lib/commands";

// Loaded only when first opened, so the dialog never weighs on the board's first load.
const NlDraftDialog = dynamic(() => import("./nl-dialog").then((m) => m.NlDraftDialog), { ssr: false });

export type AiConfig = { provider: string; sentences: readonly string[] };

export type AiHostProps = {
  boardId: string;
  store: BoardStore;
  columns: { id: string; name: string }[];
  names: Record<string, string>;
  role: Role;
  ai: AiConfig;
};

export const CREATE_WITH_AI_ID = "ai.createTask";
export const WEEKLY_SUMMARY_ID = "ai.weeklySummary";

/** Registers the two AI commands on the command bus and hosts the lazily loaded draft dialog. */
export function AiHost({ boardId, store, columns, names, role, ai }: AiHostProps) {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const canDraft = can(role, "ai", "use") && can(role, "task", "create");
  const canSummarize = can(role, "ai", "use") && can(role, "board", "read");

  useEffect(() => {
    const offs: (() => void)[] = [];
    if (canDraft) {
      offs.push(
        registerCommand({
          id: CREATE_WITH_AI_ID,
          title: "Create task with AI",
          permission: ["ai", "use"],
          run: () => {
            setEverOpened(true);
            setOpen(true);
          },
        }),
      );
    }
    if (canSummarize) {
      offs.push(
        registerCommand({
          id: WEEKLY_SUMMARY_ID,
          title: "Weekly summary",
          permission: ["ai", "use"],
          run: () => routerRef.current.push(`/boards/${boardId}/summary`),
        }),
      );
    }
    if (canSummarize) {
      for (const [id, title, path] of [
        ["ai.triage", "Triage backlog", "triage"],
        ["ai.bottlenecks", "Find bottlenecks", "bottlenecks"],
      ] as const) {
        offs.push(
          registerCommand({
            id,
            title,
            permission: ["ai", "use"],
            run: () => routerRef.current.push(`/boards/${boardId}/${path}`),
          }),
        );
      }
    }
    return () => offs.forEach((off) => off());
  }, [boardId, canDraft, canSummarize]);

  const members = useMemo(() => Object.entries(names).map(([id, name]) => ({ id, name })), [names]);
  if (!canDraft || !everOpened) return null;
  return (
    <NlDraftDialog
      open={open}
      onOpenChange={setOpen}
      boardId={boardId}
      store={store}
      columns={columns}
      members={members}
      provider={ai.provider}
      curatedSentences={ai.sentences}
    />
  );
}
