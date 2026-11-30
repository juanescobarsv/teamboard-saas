import { notFound, redirect } from "next/navigation";
import { can } from "@teamboard/shared/permissions";
import { CheckoutClient } from "@/components/billing/checkout-client";
import { resolveOrgContext } from "@/server/auth/org-context";
import { loadCheckoutSession } from "@/server/endpoints/billing";

/**
 * The fake provider's checkout page. The session must belong to the caller's organization's
 * customer; a foreign, unknown or non-fake session is the 404 page.
 */
export default async function FakeCheckoutPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  const ctx = await resolveOrgContext();
  if (!ctx) redirect("/sign-in");
  if (!can(ctx.role, "billing", "manage")) notFound();
  const session = await loadCheckoutSession(ctx, sessionId).catch(() => null);
  if (!session || session.provider !== "fake") notFound();
  return <CheckoutClient sessionId={session.id} status={session.status} />;
}
