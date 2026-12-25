"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { can } from "@teamboard/shared/permissions";
import { ROLES, type Role } from "@teamboard/shared/roles";
import { changeMemberRole, removeMemberAction } from "@/app/_actions/members";
import { Badge, Button, Panel, Select } from "@/components/ui";
import { messageFor, ROLE_LABEL } from "./messages";

export type MemberRow = {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
};

/**
 * Members with a role select and a remove button, rendered only where the matrix allows. Only an
 * owner may grant or revoke owner, so other roles do not see that option or those rows editable.
 * The server re-checks all of it.
 */
export function MembersTable({
  members,
  role,
  currentUserId,
  readOnly = false,
}: {
  members: MemberRow[];
  role: Role;
  currentUserId: string;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const canUpdate = !readOnly && can(role, "member", "update");
  const canRemove = !readOnly && can(role, "member", "delete");

  function run(fn: () => Promise<{ ok: boolean; error?: { code: string } }>) {
    setError(undefined);
    start(async () => {
      const res = await fn();
      if (!res.ok) setError(messageFor(res.error?.code ?? ""));
      router.refresh();
    });
  }

  return (
    <Panel title={`Members (${members.length})`}>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-2 text-[13px] text-critical">
          {error}
        </p>
      )}
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-left text-[13px]">
          <caption className="sr-only">Organization members</caption>
          <thead>
            <tr className="h-[34px] border-b border-border text-[11px] uppercase tracking-wide text-text-3">
              <th scope="col" className="px-3 font-medium">
                Member
              </th>
              <th scope="col" className="px-3 font-medium">
                Role
              </th>
              {(canUpdate || canRemove) && (
                <th scope="col" className="px-3 text-right font-medium">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const self = m.userId === currentUserId;
              // Non-owners cannot touch owners.
              const locked = m.role === "owner" && role !== "owner";
              const roleOptions = ROLES.filter((r) => r !== "owner" || role === "owner").map(
                (r) => ({ value: r, label: ROLE_LABEL[r] }),
              );
              return (
                <tr
                  key={m.userId}
                  data-testid={`member-${m.userId}`}
                  className="min-h-[44px] border-b border-border last:border-b-0"
                >
                  <td className="px-3 py-2">
                    <div className="font-medium text-text">
                      {m.name}
                      {self && <span className="ml-1.5 text-text-3">(you)</span>}
                    </div>
                    <div className="break-all font-mono text-[12px] text-text-2">{m.email}</div>
                  </td>
                  <td className="px-3 py-2">
                    {canUpdate && !locked && !self ? (
                      <Select
                        label={`Role of ${m.name}`}
                        className="min-w-28"
                        value={m.role}
                        disabled={pending}
                        options={roleOptions}
                        onChange={(e) =>
                          run(() =>
                            changeMemberRole({ userId: m.userId, role: e.target.value as Role }),
                          )
                        }
                      />
                    ) : (
                      <Badge>{ROLE_LABEL[m.role]}</Badge>
                    )}
                  </td>
                  {(canUpdate || canRemove) && (
                    <td className="px-3 py-2 text-right">
                      {canRemove && !locked && !self && (
                        <Button
                          variant="danger"
                          disabled={pending}
                          aria-label={`Remove ${m.name}`}
                          onClick={() => run(() => removeMemberAction({ userId: m.userId }))}
                        >
                          Remove
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
