import type { OrgContext, UserContext } from "@/server/auth/org-context";
import { list } from "@/server/endpoints/boards";
import { listMine } from "@/server/endpoints/org";
import { PaletteCommands } from "./palette-commands";

/** Server component: loads boards and organizations for the palette. Wrap in Suspense so the shell never waits. */
export async function PaletteData({ ctx, user }: { ctx: OrgContext; user: UserContext }) {
  const [boards, orgs] = await Promise.all([list.run(ctx, {}), listMine.run(user, {})]);
  return (
    <PaletteCommands
      boards={boards.ok ? boards.data.boards.map((b) => ({ id: b.id, name: b.name })) : []}
      orgs={orgs.ok ? orgs.data.map((o) => ({ id: o.id, name: o.name })) : []}
      activeOrgId={ctx.organizationId}
    />
  );
}
