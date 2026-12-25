import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { BoardAiNav } from "@/components/ai/agent-parts";
import { BottlenecksView } from "@/components/ai/bottlenecks-view";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { usage as aiUsage } from "@/server/endpoints/ai-usage";
import { snapshot } from "@/server/endpoints/tasks";

/** Sprint bottlenecks: findings backed by the recorded read-only tool calls. */
export default async function BottlenecksPage({
  params,
}: {
  params: Promise<{ boardId: string }>;
}) {
  const { boardId } = await params;
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const snap = await snapshot.run(ctx, { boardId });
  if (!snap.ok) {
    const code = snap.error.code;
    if (code === "not_found" || code === "forbidden" || code === "invalid_input") notFound();
    return (
      <ErrorState
        title="Bottlenecks could not be loaded"
        description="Reload the page to try again."
      />
    );
  }
  const usage = await aiUsage.run(ctx, {});
  return (
    <div className="flex flex-col gap-4">
      <BoardAiNav boardId={boardId} current="bottlenecks" />
      <BottlenecksView
        boardId={boardId}
        boardName={snap.data.board.name}
        usage={usage.ok ? usage.data : { used: 0, limit: 0 }}
        canGenerate={can(ctx.role, "ai", "use")}
      />
    </div>
  );
}
