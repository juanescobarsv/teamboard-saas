import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { AuditDigestView } from "@/components/ai/audit-digest-view";
import { AuditTable } from "@/components/audit/audit-table";
import { ErrorState, Panel } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { list } from "@/server/endpoints/audit";
import { list as listMembers } from "@/server/endpoints/members";

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  if (!can(ctx.role, "audit", "read")) notFound();
  const raw = (await searchParams).cursor;
  const cursor = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  const [res, members] = await Promise.all([list.run(ctx, { cursor }), listMembers.run(ctx, {})]);
  if (!res.ok) {
    if (res.error.code === "forbidden" || res.error.code === "not_found") notFound();
    if (res.error.code === "invalid_input") redirect("/audit");
    return (
      <ErrorState
        title="The audit log could not be loaded"
        description="Reload the page to try again."
      />
    );
  }
  const names = members.ok ? Object.fromEntries(members.data.map((m) => [m.userId, m.name])) : {};
  return (
    <div className="flex flex-col gap-4">
      {can(ctx.role, "ai", "use") && <AuditDigestView />}
      <Panel title="Audit log">
        <AuditTable events={res.data.events} names={names} nextCursor={res.data.nextCursor} />
      </Panel>
    </div>
  );
}
