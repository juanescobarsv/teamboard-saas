"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { Role } from "@teamboard/shared/roles";
import { ROLES } from "@teamboard/shared/roles";
import { inviteMember } from "@/app/_actions/members";
import { Button, Input, Meter, Panel, Select } from "@/components/ui";
import { messageFor, ROLE_LABEL } from "./messages";

export type SeatUsage = { used: number; limit: number; plan: "free" | "pro" };

/**
 * Invite form with a seat meter. At the limit the form is disabled next to an upgrade prompt; if the
 * server still answers `limit_reached` (a race) the prompt appears too. Only an owner can invite owners.
 */
export function InviteForm({ seats, role }: { seats: SeatUsage; role: Role }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("member");
  const [error, setError] = useState<string | undefined>();
  const [limitHit, setLimitHit] = useState(false);
  const [done, setDone] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const atLimit = seats.used >= seats.limit || limitHit;
  const options = ROLES.filter((r) => r !== "owner" || role === "owner").map((r) => ({
    value: r,
    label: ROLE_LABEL[r],
  }));

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    setDone(undefined);
    start(async () => {
      const res = await inviteMember({ email, role: inviteRole });
      if (res.ok) {
        setDone(email.trim().toLowerCase());
        setEmail("");
        router.refresh();
        return;
      }
      if (res.error.code === "limit_reached") setLimitHit(true);
      else setError(messageFor(res.error.code));
    });
  }

  return (
    <Panel title="Invite a teammate">
      <div className="flex flex-col gap-3 p-3">
        <Meter
          className="w-56"
          label="Seats"
          value={Math.min(seats.used, seats.limit)}
          max={seats.limit}
        />
        {atLimit && (
          <p role="status" className="text-[13px] text-text-2" data-testid="seat-limit-prompt">
            You have reached the {seats.plan === "free" ? "Free" : "Pro"} plan limit of{" "}
            {seats.limit} seats.{" "}
            <Link href="/billing" className="text-accent underline">
              Upgrade your plan
            </Link>{" "}
            or revoke an invitation.
          </p>
        )}
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Input
              label="Email"
              type="email"
              autoComplete="off"
              required
              value={email}
              disabled={atLimit}
              error={error}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Select
            label="Role"
            value={inviteRole}
            disabled={atLimit}
            options={options}
            onChange={(e) => setInviteRole(e.target.value as Role)}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={atLimit || pending || email.trim().length === 0}
          >
            {pending ? "Inviting" : "Send invite"}
          </Button>
        </form>
        {done && (
          <p role="status" className="text-[13px] text-good" data-testid="invite-done">
            Invitation created for {done}. Copy its link from the list below.
          </p>
        )}
      </div>
    </Panel>
  );
}
