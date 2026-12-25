import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { BoardAiNav } from "@/components/ai/agent-parts";
import { SummaryView } from "@/components/ai/summary-view";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { usage as aiUsage } from "@/server/endpoints/ai-usage";
import { snapshot } from "@/server/endpoints/tasks";

/** Weekly summary: counts from SQL, validated items streamed from `POST /api/ai/summary`. */
export default async function SummaryPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const snap = await snapshot.run(ctx, { boardId });
  if (!snap.ok) {
    const code = snap.error.code;
    if (code === "not_found" || code === "forbidden" || code === "invalid_input") notFound();
    return (
      <ErrorState
        title="The summary could not be loaded"
        description="Reload the page to try again."
      />
    );
  }
  const usage = await aiUsage.run(ctx, {});
  const taskIds = Object.fromEntries(snap.data.tasks.map((t) => [`T${t.number}`, t.id]));
  return (
    <div className="flex flex-col gap-4">
      <BoardAiNav boardId={boardId} current="summary" />
      <SummaryView
        boardId={boardId}
        boardName={snap.data.board.name}
        taskIds={taskIds}
        usage={usage.ok ? usage.data : { used: 0, limit: 0 }}
        canGenerate={can(ctx.role, "ai", "use")}
      />
    </div>
  );
}
