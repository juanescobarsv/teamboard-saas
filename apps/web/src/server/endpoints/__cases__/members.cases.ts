import { defineCases } from "../__suites__/cases";

/**
 * Organization b's owner replays organization a's IDs. `members.invite` and `members.leave` take
 * no foreign ID: b's own seeded state makes them fail with a closed code (b is over its Free seat
 * count; b's owner is its last owner), which `alsoAllow` accepts without ever returning a foreign
 * row.
 */
export default defineCases("members", {
  "members.list": { input: () => ({}), isolation: "own_only" },
  "invitations.list": { input: () => ({}), isolation: "own_only" },
  "members.invite": {
    input: (w) => ({ email: `new-${w.id()}@example.test`, role: "member" }),
    isolation: "own_only",
    alsoAllow: ["limit_reached"],
  },
  "invitations.revoke": {
    input: (w) => ({ invitationId: w.a.invitation.id }),
    isolation: "not_found",
  },
  "invitations.get": {
    input: (w) => ({ invitationId: w.a.invitation.id }),
    isolation: "not_found",
  },
  "invitations.accept": {
    input: (w) => ({ invitationId: w.a.invitation.id }),
    isolation: "not_found",
  },
  "members.remove": { input: (w) => ({ userId: w.a.users.member.id }), isolation: "not_found" },
  "members.leave": { input: () => ({}), isolation: "own_only", alsoAllow: ["conflict"] },
  "members.changeRole": {
    input: (w) => ({ userId: w.a.users.member.id, role: "viewer" }),
    isolation: "not_found",
  },
});
