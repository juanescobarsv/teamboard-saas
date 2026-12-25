import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { InvitationsPanel, type InvitationRow } from "./invitations-panel";
import { InviteForm, type SeatUsage } from "./invite-form";
import { MembersTable, type MemberRow } from "./members-table";
import { OrgZones } from "./org-zones";

export type MembersViewProps = {
  role: Role;
  currentUserId: string;
  orgName: string;
  members: MemberRow[];
  /** Empty for roles without `invitation:read`; the server never sends them. */
  invitations: InvitationRow[];
  seats: SeatUsage;
  /** Seeded organization of the public demo: the server refuses membership changes and deletion. */
  demoLocked?: boolean;
};

/** Members page body. Every section is gated by the one permission matrix. */
export function MembersView({
  role,
  currentUserId,
  orgName,
  members,
  invitations,
  seats,
  demoLocked = false,
}: MembersViewProps) {
  const canInvite = !demoLocked && can(role, "invitation", "create");
  const canSeeInvitations = can(role, "invitation", "read");
  return (
    <div className="flex flex-col gap-4">
      {demoLocked && (
        <p
          role="note"
          data-testid="demo-locked"
          className="rounded-panel border border-border p-3 text-[13px] text-text-2"
        >
          This demo organization is shared by every visitor, so invitations, roles, removal and
          deletion are locked here. Sign out and create an account with your own organization to try
          them.
        </p>
      )}
      {canInvite && <InviteForm seats={seats} role={role} />}
      <MembersTable
        members={members}
        role={role}
        currentUserId={currentUserId}
        readOnly={demoLocked}
      />
      {canSeeInvitations && <InvitationsPanel invitations={invitations} />}
      {!demoLocked && <OrgZones role={role} orgName={orgName} />}
    </div>
  );
}
