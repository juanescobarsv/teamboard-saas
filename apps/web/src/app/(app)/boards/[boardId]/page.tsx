import { notFound, redirect } from "next/navigation";
import { ActivityFeed } from "@/components/audit/activity-feed";
import { Board } from "@/components/board/board";
import { ErrorState } from "@/components/ui";
import { getEnv } from "@/lib/env";
import { CURATED_SENTENCES } from "@/server/ai/nl-create";
import { resolveOrgContext } from "@/server/auth/org-context";
import { boardActivity } from "@/server/endpoints/audit";
import { list as listMembers } from "@/server/endpoints/members";
import { snapshot } from "@/server/endpoints/tasks";

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const [snap, activity, members] = await Promise.all([
    snapshot.run(ctx, { boardId }),
    boardActivity.run(ctx, { boardId }),
    listMembers.run(ctx, {}),
  ]);
  if (!snap.ok) {
    // Unknown, archived, foreign and forbidden boards are indistinguishable: the 404 page.
    const code = snap.error.code;
    if (code === "not_found" || code === "forbidden" || code === "invalid_input") notFound();
    return (
      <ErrorState
        title="The board could not be loaded"
        description="Reload the page to try again."
      />
    );
  }
  const names = members.ok ? Object.fromEntries(members.data.map((m) => [m.userId, m.name])) : {};
  return (
    <Board
      boardId={boardId}
      columns={snap.data.columns.map((c) => ({ id: c.id, name: c.name }))}
      snapshot={snap.data}
      role={ctx.role}
      ai={{ provider: getEnv().AI_PROVIDER, sentences: CURATED_SENTENCES }}
      names={names}
      activity={<ActivityFeed events={activity.ok ? activity.data.events : []} names={names} />}
    />
  );
}
