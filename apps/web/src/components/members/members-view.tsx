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
};

/** Members page body. Every section is gated by the one permission matrix. */
export function MembersView({ role, currentUserId, orgName, members, invitations, seats }: MembersViewProps) {
  const canInvite = can(role, "invitation", "create");
  const canSeeInvitations = can(role, "invitation", "read");
  return (
    <div className="flex flex-col gap-4">
      {canInvite && <InviteForm seats={seats} role={role} />}
      <MembersTable members={members} role={role} currentUserId={currentUserId} />
      {canSeeInvitations && <InvitationsPanel invitations={invitations} />}
      <OrgZones role={role} orgName={orgName} />
    </div>
  );
}
