"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { createBoard } from "@/app/_actions/boards";
import { Button, Dialog, Input } from "@/components/ui";

const MESSAGES: Record<string, string> = {
  limit_reached: "Your plan's board limit is reached. Upgrade to add more boards.",
  forbidden: "You do not have permission to create boards.",
  rate_limited: "Too many new boards. Wait a few minutes and try again.",
  invalid_input: "Enter a name of 1 to 80 characters.",
};

/** "New board" button and dialog. The server re-checks the limit and permission in its transaction. */
export function NewBoardDialog({ disabled = false }: { disabled?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();

  function close(next: boolean) {
    setOpen(next);
    if (!next) {
      setName("");
      setError(undefined);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    start(async () => {
      const res = await createBoard({ name });
      if (res.ok) {
        close(false);
        router.refresh();
        return;
      }
      setError(MESSAGES[res.error.code] ?? "Could not create the board. Try again.");
    });
  }

  return (
    <>
      <Button variant="primary" disabled={disabled} onClick={() => setOpen(true)}>
        New board
      </Button>
      <Dialog
        open={open}
        onOpenChange={close}
        title="New board"
        description="Four columns are added: Backlog, In progress, Review and Done."
      >
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Input
            label="Board name"
            value={name}
            maxLength={80}
            required
            data-autofocus
            error={error}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={pending || name.trim().length === 0}>
              {pending ? "Creating" : "Create board"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
