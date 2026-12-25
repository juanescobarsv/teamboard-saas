"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { leaveOrganization } from "@/app/_actions/members";
import { deleteOrg } from "@/app/_actions/org";
import { Button, Dialog, Input, Panel } from "@/components/ui";
import { messageFor } from "./messages";

/**
 * Leave organization (everyone) and the owner-only delete zone with typed confirmation (the user
 * must type the organization name). The last owner cannot leave; the server answers `conflict`.
 */
export function OrgZones({ role, orgName }: { role: Role; orgName: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, start] = useTransition();
  const canDelete = can(role, "organization", "delete");

  function leave() {
    setError(undefined);
    start(async () => {
      const res = await leaveOrganization({});
      if (res.ok) {
        // The active organization is gone; the layout redirects to onboarding or another org.
        router.push("/boards");
        router.refresh();
        return;
      }
      setError(
        res.error.code === "conflict"
          ? "You are the last owner. Make someone else an owner first."
          : messageFor(res.error.code),
      );
    });
  }

  function remove(e: FormEvent) {
    e.preventDefault();
    if (typed !== orgName) return;
    setError(undefined);
    start(async () => {
      const res = await deleteOrg({});
      if (res.ok) {
        router.push("/boards");
        router.refresh();
        return;
      }
      setOpen(false);
      setError(
        res.error.code === "conflict"
          ? "This organization has a subscription that renews. Cancel it on the billing page first."
          : messageFor(res.error.code),
      );
    });
  }

  return (
    <Panel title="Danger zone">
      <div className="flex flex-col gap-3 p-3 text-[13px]">
        {error && (
          <p role="alert" className="text-critical">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-text-2">Leave {orgName}. Your tasks are unassigned.</p>
          <Button variant="danger" disabled={pending} onClick={leave}>
            Leave organization
          </Button>
        </div>
        {canDelete && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
            data-testid="delete-zone"
          >
            <p className="text-text-2">
              Delete the organization with all boards, tasks and history. This cannot be undone.
            </p>
            <Button variant="danger" onClick={() => setOpen(true)}>
              Delete organization
            </Button>
          </div>
        )}
      </div>
      {canDelete && (
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setTyped("");
          }}
          title="Delete organization"
          description={`Type ${orgName} to confirm.`}
        >
          <form onSubmit={remove} className="flex flex-col gap-3">
            <Input
              label="Organization name"
              value={typed}
              autoComplete="off"
              data-autofocus
              onChange={(e) => setTyped(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" disabled={pending || typed !== orgName}>
                {pending ? "Deleting" : "Delete organization"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </Panel>
  );
}
