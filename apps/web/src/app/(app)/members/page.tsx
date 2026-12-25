import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { MembersView } from "@/components/members/members-view";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { list, listInvitations } from "@/server/endpoints/members";
import { isLockedDemoOrg } from "@/server/kit/demo-guard";
import { current } from "@/server/endpoints/org";

export const metadata = { title: "Members" };

export default async function MembersPage() {
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const wantsInvitations = can(ctx.role, "invitation", "read");
  const [members, org, invitations] = await Promise.all([
    list.run(ctx, {}),
    current.run(ctx, {}),
    // Never requested for roles without invitation:read. Owner-role invitations (their ID is the
    // accept capability) are filtered out server-side for non-owners.
    wantsInvitations ? listInvitations.run(ctx, {}) : Promise.resolve(null),
  ]);
  for (const res of [members, org, invitations]) {
    if (res && !res.ok && (res.error.code === "forbidden" || res.error.code === "not_found"))
      notFound();
  }
  if (!members.ok || !org.ok || (invitations && !invitations.ok)) {
    return (
      <ErrorState title="Members could not be loaded" description="Reload the page to try again." />
    );
  }
  const pending = invitations?.ok ? invitations.data : [];
  return (
    <MembersView
      role={ctx.role}
      currentUserId={ctx.userId}
      orgName={org.data.name}
      members={members.data}
      demoLocked={isLockedDemoOrg(ctx.organizationId)}
      invitations={pending}
      seats={{
        used: members.data.length + pending.length,
        limit: PLAN_LIMITS[org.data.plan].seats,
        plan: org.data.plan,
      }}
    />
  );
}
