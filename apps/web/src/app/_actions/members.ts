"use server";

import {
  acceptInvitation,
  changeRole,
  invite,
  leave,
  removeMember,
  revokeInvitation,
} from "@/server/endpoints/members";

export const inviteMember = invite.action;
export const revokeInvitationAction = revokeInvitation.action;
export const acceptInvitationAction = acceptInvitation.action;
export const removeMemberAction = removeMember.action;
export const leaveOrganization = leave.action;
export const changeMemberRole = changeRole.action;
