import Link from "next/link";
import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { EmptyState, Meter, Panel } from "@/components/ui";
import { NewBoardDialog } from "./new-board-dialog";

export type BoardListProps = {
  boards: { id: string; name: string; taskCount: number }[];
  usage: { used: number; limit: number; plan: "free" | "pro" };
  role: Role;
};

/**
 * Boards of the organization with task counts. The create button is hidden for roles without
 * `board:create`; at the plan limit it is disabled next to the usage meter and an upgrade prompt.
 */
export function BoardList({ boards, usage, role }: BoardListProps) {
  const canCreate = can(role, "board", "create");
  const atLimit = usage.used >= usage.limit;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Meter className="w-56" label="Boards" value={usage.used} max={usage.limit} />
        {canCreate && <NewBoardDialog disabled={atLimit} />}
      </div>
      {atLimit && canCreate && (
        <p role="status" className="text-[13px] text-text-2" data-testid="board-limit-prompt">
          You have reached the {usage.plan === "free" ? "Free" : "Pro"} plan limit of {usage.limit}{" "}
          boards.{" "}
          <Link href="/billing" className="text-accent underline">
            Upgrade your plan
          </Link>{" "}
          to add more.
        </p>
      )}
      <Panel title="Boards">
        {boards.length === 0 ? (
          <EmptyState
            title="No boards yet"
            description={
              canCreate
                ? "Create a board to start tracking tasks."
                : "Ask an admin or member to create one."
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {boards.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/boards/${b.id}`}
                  className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-[13px] hover:bg-raised"
                >
                  <span className="truncate font-medium text-text">{b.name}</span>
                  <span className="font-mono tabular-nums text-text-2">
                    {b.taskCount} {b.taskCount === 1 ? "task" : "tasks"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
