"use client";

import { useId, useState } from "react";
import { keyBetween } from "@teamboard/shared/board";
import { TASK_PRIORITIES } from "@teamboard/shared/ai";
import { draftTask } from "@/app/_actions/ai-nl";
import type { BoardStore } from "@/components/board/board-store";
import { Badge, Button, Dialog, Input, Select, Textarea } from "@/components/ui";
import { classifyFailure, FailureNotice, type AiFailure } from "./states";

export const SENTENCE_LIMIT = 500;

export type Draft = {
  title: string;
  description: string | null;
  columnId: string | null;
  assigneeId: string | null;
  priority: (typeof TASK_PRIORITIES)[number] | null;
  dueDate: string | null;
  unresolved: string[];
  fallback: boolean;
};

export type DraftResponse =
  | {
      ok: true;
      data: {
        status: "ok" | "fallback" | "replay_miss";
        draft: Draft;
        curatedSentences?: readonly string[];
      };
    }
  | { ok: false; error: { code: string; message?: string } };

export type NlDraftDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boardId: string;
  store: BoardStore;
  columns: { id: string; name: string }[];
  members: { id: string; name: string }[];
  /** `replay` shows the curated sentences under an "AI: replay" label. */
  provider: string;
  curatedSentences?: readonly string[];
  /** Tests inject a fake; production calls `ai.draftTask`. */
  draftAction?: (input: { boardId: string; sentence: string }) => Promise<DraftResponse>;
};

type Phase =
  | { kind: "input" }
  | { kind: "loading" }
  | { kind: "preview"; fallback: boolean }
  | { kind: "failed"; failure: AiFailure; hasDraft: boolean };

const PRIORITY_OPTIONS = [
  { value: "", label: "None" },
  ...TASK_PRIORITIES.map((p) => ({ value: p, label: p })),
];

export function NlDraftDialog(props: NlDraftDialogProps) {
  const { open, onOpenChange, boardId, store, columns, members, provider } = props;
  const [sentence, setSentence] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "input" });
  const [edit, setEdit] = useState<Draft | null>(null);
  const [curated, setCurated] = useState<readonly string[]>(props.curatedSentences ?? []);
  const hintId = useId();

  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setSentence("");
      setPhase({ kind: "input" });
      setEdit(null);
    }
  };

  async function generate() {
    if (!sentence.trim()) return;
    setPhase({ kind: "loading" });
    const call = props.draftAction ?? ((i) => draftTask(i) as Promise<DraftResponse>);
    let res: DraftResponse;
    try {
      res = await call({ boardId, sentence: sentence.trim() });
    } catch {
      setPhase({ kind: "failed", failure: "unavailable", hasDraft: false });
      return;
    }
    if (!res.ok) {
      setPhase({
        kind: "failed",
        failure: classifyFailure(res.error.code, res.error.message),
        hasDraft: false,
      });
      return;
    }
    const { status, draft, curatedSentences } = res.data;
    if (curatedSentences) setCurated(curatedSentences);
    setEdit(draft);
    if (status === "replay_miss")
      setPhase({ kind: "failed", failure: "replay_miss", hasDraft: true });
    else setPhase({ kind: "preview", fallback: status === "fallback" || draft.fallback });
  }

  function confirm() {
    if (!edit || !edit.title.trim()) return;
    const columnId = edit.columnId ?? columns[0]?.id;
    if (!columnId) return;
    // The only write path: the board store, which calls `tasks.create`.
    const last = store
      .getView()
      .tasks.filter((t) => t.columnId === columnId)
      .map((t) => t.position)
      .sort()
      .at(-1);
    void store.dispatch({
      mutationId: crypto.randomUUID(),
      op: {
        kind: "create",
        columnId,
        position: keyBetween(last ?? null, null),
        title: edit.title.trim(),
        description: edit.description || null,
        assigneeId: edit.assigneeId,
        priority: edit.priority ?? undefined,
        dueDate: edit.dueDate,
      },
    });
    close(false);
  }

  const showCurated =
    provider === "replay" &&
    curated.length > 0 &&
    (phase.kind === "input" || phase.kind === "failed");
  const editing =
    edit !== null && (phase.kind === "preview" || (phase.kind === "failed" && phase.hasDraft));

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Create task with AI"
      description="Describe the task in one sentence. You review it before anything is created."
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between">
          <Badge>{`AI: ${provider}`}</Badge>
        </div>
        <Textarea
          label="Task sentence"
          data-autofocus
          maxLength={SENTENCE_LIMIT}
          value={sentence}
          onChange={(e) => setSentence(e.target.value)}
          disabled={phase.kind === "loading"}
        />
        <p
          id={hintId}
          className="text-right font-mono text-[11px] tabular-nums text-text-3"
          aria-live="polite"
        >
          {`${sentence.length} / ${SENTENCE_LIMIT}`}
        </p>

        {showCurated && (
          <div className="flex flex-col gap-1">
            <p className="text-[12px] font-medium text-text-2">Recorded sentences you can try</p>
            <ul className="flex flex-col gap-1">
              {curated.map((s) => (
                <li key={s}>
                  <button
                    type="button"
                    className="min-h-11 w-full text-left text-[13px] text-accent underline md:min-h-0"
                    onClick={() => setSentence(s)}
                  >
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {phase.kind === "failed" && <FailureNotice failure={phase.failure} />}
        {phase.kind === "preview" && phase.fallback && (
          <p role="status" className="text-[12px] text-text-2">
            The AI answer could not be used, so the task starts from your sentence. Edit it below.
          </p>
        )}

        {editing && edit && (
          <fieldset className="flex flex-col gap-2" aria-label="Draft preview">
            <Input
              label="Title"
              value={edit.title}
              maxLength={200}
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
            />
            <Select
              label="Assignee"
              value={edit.assigneeId ?? ""}
              options={[
                { value: "", label: "Unassigned" },
                ...members.map((m) => ({ value: m.id, label: m.name })),
              ]}
              onChange={(e) => setEdit({ ...edit, assigneeId: e.target.value || null })}
            />
            <Input
              label="Due date"
              type="date"
              value={edit.dueDate ?? ""}
              onChange={(e) => setEdit({ ...edit, dueDate: e.target.value || null })}
            />
            <Select
              label="Priority"
              value={edit.priority ?? ""}
              options={PRIORITY_OPTIONS}
              onChange={(e) =>
                setEdit({ ...edit, priority: (e.target.value || null) as Draft["priority"] })
              }
            />
            <Select
              label="Column"
              value={edit.columnId ?? ""}
              options={[
                { value: "", label: `Default (${columns[0]?.name ?? "first column"})` },
                ...columns.map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={(e) => setEdit({ ...edit, columnId: e.target.value || null })}
            />
            {edit.unresolved.length > 0 && (
              <p role="status" className="text-[12px] text-text-2">
                {`Could not match: ${edit.unresolved.join(", ")}. Those fields are left empty.`}
              </p>
            )}
          </fieldset>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => close(false)}>
            Cancel
          </Button>
          {editing ? (
            <Button variant="primary" onClick={confirm} disabled={!edit?.title.trim()}>
              Create task
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={generate}
              disabled={!sentence.trim() || phase.kind === "loading"}
            >
              {phase.kind === "loading" ? "Drafting..." : "Draft task"}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
