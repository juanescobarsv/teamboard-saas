"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import type { BoardStore } from "@/components/board/board-store";
import { Button } from "@/components/ui";
import { registerCommand } from "@/lib/commands";

// Loaded only when first opened, so the dialog never weighs on the board's first load.
const NlDraftDialog = dynamic(() => import("./nl-dialog").then((m) => m.NlDraftDialog), {
  ssr: false,
});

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

const TOOL_LINKS = [
  ["summary", "Weekly summary"],
  ["triage", "Triage backlog"],
  ["bottlenecks", "Find bottlenecks"],
] as const;

/** The AI tools of a board: a visible row (the touch path) plus the same commands on the command bus. */
export function AiHost({ boardId, store, columns, names, role, ai }: AiHostProps) {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const openDraft = useCallback(() => {
    setEverOpened(true);
    setOpen(true);
  }, []);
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
          run: openDraft,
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
  }, [boardId, canDraft, canSummarize, openDraft]);

  const members = useMemo(() => Object.entries(names).map(([id, name]) => ({ id, name })), [names]);
  if (!canDraft && !canSummarize) return null;
  return (
    <>
      <nav aria-label="AI tools" className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-[12px] text-text-2">AI tools</span>
        {canDraft && <Button onClick={openDraft}>Create with AI</Button>}
        {canSummarize &&
          TOOL_LINKS.map(([path, label]) => (
            <Link
              key={path}
              href={`/boards/${boardId}/${path}`}
              prefetch={false}
              className="inline-flex min-h-11 items-center rounded-control border border-border-strong px-2.5 text-text hover:bg-raised md:min-h-[26px]"
            >
              {label}
            </Link>
          ))}
      </nav>
      {canDraft && everOpened && (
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
      )}
    </>
  );
}
