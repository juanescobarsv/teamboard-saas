import { notFound, redirect } from "next/navigation";
import { BoardList } from "@/components/board/board-list";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { list } from "@/server/endpoints/boards";

export default async function BoardsPage() {
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  const res = await list.run(ctx, {});
  if (!res.ok) {
    if (res.error.code === "forbidden" || res.error.code === "not_found") notFound();
    return (
      <ErrorState title="Boards could not be loaded" description="Reload the page to try again." />
    );
  }
  return <BoardList boards={res.data.boards} usage={res.data.usage} role={ctx.role} />;
}
