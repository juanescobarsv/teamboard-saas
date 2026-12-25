import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { BillingView } from "@/components/billing/billing-view";
import { ErrorState } from "@/components/ui";
import { resolveOrgContext } from "@/server/auth/org-context";
import { scheduleBackground } from "@/server/billing/jobs";
import { drainBillingJobs } from "@/server/billing/processor";
import { listEvents, overview } from "@/server/endpoints/billing";

/** Owner-only: everyone else gets the 404 page. Loading the page also nudges due billing jobs. */
export default async function BillingPage() {
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  if (!can(ctx.role, "billing", "manage")) notFound();
  scheduleBackground(() => drainBillingJobs());
  const [o, events] = await Promise.all([overview.run(ctx, {}), listEvents.run(ctx, {})]);
  if (!o.ok || !events.ok) {
    const code = !o.ok ? o.error.code : !events.ok ? events.error.code : "";
    if (code === "forbidden" || code === "not_found") notFound();
    return (
      <ErrorState title="Billing could not be loaded" description="Reload the page to try again." />
    );
  }
  return <BillingView overview={o.data} events={events.data} />;
}
