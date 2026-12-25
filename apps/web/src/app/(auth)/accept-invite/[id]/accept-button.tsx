"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { acceptInvitationAction } from "@/app/_actions/members";
import { Button } from "@/components/ui";

/** Accepts the invitation and lands on /boards (the action also makes the organization active). */
export function AcceptButton({ invitationId }: { invitationId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();

  function accept() {
    setError(undefined);
    start(async () => {
      const res = await acceptInvitationAction({ invitationId });
      if (res.ok) {
        router.push("/boards");
        router.refresh();
        return;
      }
      setError(
        res.error.code === "conflict"
          ? "This invitation can no longer be accepted. You may already be a member."
          : res.error.code === "forbidden"
            ? "The shared demo users cannot join organizations. Sign up with your own account to try this."
            : "Could not accept the invitation. Try again.",
      );
    });
  }

  return (
    <div className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="text-[13px] text-critical">
          {error}
        </p>
      )}
      <Button variant="primary" disabled={pending} onClick={accept}>
        {pending ? "Joining" : "Accept invitation"}
      </Button>
    </div>
  );
}
