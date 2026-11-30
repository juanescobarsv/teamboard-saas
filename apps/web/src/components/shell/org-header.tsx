import { Badge } from "@/components/ui";
import type { OrgContext, UserContext } from "@/server/auth/org-context";
import { current, listMine } from "@/server/endpoints/org";
import { OrgSwitcher, SignOutButton } from "./org-switcher";

const PLAN_LABEL = { free: "Free", pro: "Pro" } as const;

/**
 * Organization name plus plan badge, from `org.current`; with a `user` it also shows the
 * organization switcher (`org.listMine`) and sign out. Server component; wrap in Suspense.
 */
export async function OrgHeader({ ctx, user }: { ctx: OrgContext; user?: UserContext }) {
  const [res, mine] = await Promise.all([
    current.run(ctx, {}),
    user ? listMine.run(user, {}) : Promise.resolve(null),
  ]);
  if (!res.ok) return <span className="text-[13px] text-text-2">Organization</span>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[13px] font-semibold text-text" data-testid="org-name">
          {res.data.name}
        </span>
        <Badge data-testid="plan-badge">{PLAN_LABEL[res.data.plan]}</Badge>
      </div>
      {user && (
        <div className="flex items-center gap-1">
          {mine?.ok && <OrgSwitcher orgs={mine.data} activeId={res.data.id} />}
          <SignOutButton />
        </div>
      )}
    </div>
  );
}
