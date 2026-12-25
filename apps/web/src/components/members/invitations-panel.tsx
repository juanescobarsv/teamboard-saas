"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { revokeInvitationAction } from "@/app/_actions/members";
import { Badge, Button, EmptyState, Panel } from "@/components/ui";
import type { Role } from "@teamboard/shared/roles";
import { inviteLinkPath, messageFor, ROLE_LABEL } from "./messages";

export type InvitationRow = {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
};

const fmt = (iso: string) => iso.slice(0, 16).replace("T", " ") + " UTC";

/**
 * Pending invitations. Email delivery is outbox-only in this demo, so every row says "not sent" and
 * offers the link to copy. Rendered only for roles with `invitation:read`.
 */
export function InvitationsPanel({ invitations }: { invitations: InvitationRow[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [copied, setCopied] = useState<string | undefined>();
  const [pending, start] = useTransition();

  async function copy(inv: InvitationRow) {
    const url = `${window.location.origin}${inviteLinkPath(inv.id, inv.email)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(inv.id);
    } catch {
      setError("Could not copy. Select the link manually.");
    }
  }

  function revoke(id: string) {
    setError(undefined);
    start(async () => {
      const res = await revokeInvitationAction({ invitationId: id });
      if (!res.ok) setError(messageFor(res.error.code));
      router.refresh();
    });
  }

  return (
    <Panel title={`Invitations (${invitations.length})`}>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-2 text-[13px] text-critical">
          {error}
        </p>
      )}
      {invitations.length === 0 ? (
        <EmptyState
          title="No pending invitations"
          description="Invite a teammate with the form above."
        />
      ) : (
        <ul className="divide-y divide-border">
          {invitations.map((inv) => (
            <li
              key={inv.id}
              data-testid="invitation-row"
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]"
            >
              <div className="min-w-0">
                <div className="break-all font-mono text-text">{inv.email}</div>
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-text-2">
                  <Badge>{ROLE_LABEL[inv.role]}</Badge>
                  <span>
                    Expires <span className="font-mono tabular-nums">{fmt(inv.expiresAt)}</span>
                  </span>
                  <span className="text-text-3">Not sent, copy link</span>
                </div>
              </div>
              <div className="flex gap-2">
                <Button onClick={() => copy(inv)} aria-label={`Copy invite link for ${inv.email}`}>
                  {copied === inv.id ? "Copied" : "Copy link"}
                </Button>
                <Button
                  variant="danger"
                  disabled={pending}
                  onClick={() => revoke(inv.id)}
                  aria-label={`Revoke invitation for ${inv.email}`}
                >
                  Revoke
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
