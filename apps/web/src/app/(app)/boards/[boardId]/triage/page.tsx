import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { BoardAiNav } from "@/components/ai/agent-parts";
import { TriageView } from "@/components/ai/triage-view";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { usage as aiUsage } from "@/server/endpoints/ai-usage";
import { list as listMembers } from "@/server/endpoints/members";
import { snapshot } from "@/server/endpoints/tasks";

/** Backlog triage: an agent proposes, a person with `task:update` approves each suggestion. */
export default async function TriagePage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const snap = await snapshot.run(ctx, { boardId });
  if (!snap.ok) {
    const code = snap.error.code;
    if (code === "not_found" || code === "forbidden" || code === "invalid_input") notFound();
    return (
      <ErrorState title="Triage could not be loaded" description="Reload the page to try again." />
    );
  }
  const [usage, members] = await Promise.all([aiUsage.run(ctx, {}), listMembers.run(ctx, {})]);
  return (
    <div className="flex flex-col gap-4">
      <BoardAiNav boardId={boardId} current="triage" />
      <TriageView
        boardId={boardId}
        boardName={snap.data.board.name}
        members={members.ok ? members.data.map((m) => ({ id: m.userId, name: m.name })) : []}
        usage={usage.ok ? usage.data : { used: 0, limit: 0 }}
        canGenerate={can(ctx.role, "ai", "use")}
        canApply={can(ctx.role, "task", "update")}
      />
    </div>
  );
}
