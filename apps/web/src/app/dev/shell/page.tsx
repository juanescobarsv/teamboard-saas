import { notFound } from "next/navigation";
import { ROLES, type Role } from "@teamboard/shared/roles";
import { Shell } from "@/components/shell/shell";
import { Badge, EmptyState, Panel } from "@/components/ui";

export const dynamic = "force-dynamic";

/** Shell harness with synthetic data (no auth). 404 unless NODE_ENV=development or DEMO_MODE=true or 1. `?role=` picks the nav. */
export default async function ShellHarnessPage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  if (process.env.NODE_ENV !== "development" && !["true", "1"].includes(process.env.DEMO_MODE ?? "")) notFound();
  const { role: raw } = await searchParams;
  const role: Role = ROLES.find((r) => r === raw) ?? "owner";
  return (
    <Shell
      role={role}
      orgSlot={
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-text">Acme Robotics</span>
          <Badge>Pro</Badge>
        </div>
      }
    >
      <Panel title={`Shell harness (${role})`}>
        <EmptyState title="Page content goes here" description="Synthetic placeholder inside the app shell." />
      </Panel>
    </Shell>
  );
}
