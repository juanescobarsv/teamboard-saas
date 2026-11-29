import { Badge } from "@/components/ui";
import type { OrgContext } from "@/server/auth/org-context";
import { current } from "@/server/endpoints/org";

const PLAN_LABEL = { free: "Free", pro: "Pro" } as const;

/** Organization name plus plan badge, from `org.current`. Server component; wrap in Suspense. */
export async function OrgHeader({ ctx }: { ctx: OrgContext }) {
  const res = await current.run(ctx, {});
  if (!res.ok) return <span className="text-[13px] text-text-2">Organization</span>;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="truncate text-[13px] font-semibold text-text" data-testid="org-name">
        {res.data.name}
      </span>
      <Badge data-testid="plan-badge">{PLAN_LABEL[res.data.plan]}</Badge>
    </div>
  );
}
