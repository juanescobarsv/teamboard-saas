"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  completeBillingFakeCheckout,
  getBillingOverview,
  retryBillingJobs,
} from "@/app/_actions/billing";
import { Badge, Button, Panel } from "@/components/ui";

const POLL_MS = 500;
const POLL_LIMIT = 40;

/**
 * The fake provider's stand-in for Stripe's hosted page. After "paying" it polls `billing.overview`
 * until the plan is Pro, then refreshes the shell (plan badge) and returns to the billing page.
 */
export function CheckoutClient({
  sessionId,
  status,
}: {
  sessionId: string;
  status: "open" | "complete" | "expired";
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<"idle" | "paying" | "waiting" | "failed">("idle");
  const [error, setError] = useState<string | undefined>();
  const busy = phase === "paying" || phase === "waiting";

  async function pay() {
    setPhase("paying");
    setError(undefined);
    const res = await completeBillingFakeCheckout({ sessionId });
    if (!res.ok) {
      setPhase("failed");
      setError(
        res.error.code === "conflict"
          ? "This checkout was already used."
          : "The payment could not be completed.",
      );
      return;
    }
    setPhase("waiting");
    for (let i = 0; i < POLL_LIMIT; i++) {
      const o = await getBillingOverview({});
      if (o.ok && o.data.plan === "pro") {
        router.push("/billing");
        router.refresh();
        return;
      }
      // Processing normally starts after the webhook response; nudge it if it is slow.
      if (i === 4) await retryBillingJobs({});
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    setPhase("failed");
    setError("The plan has not changed yet. Open the billing page and use Retry due jobs.");
  }

  return (
    <Panel title="Checkout" actions={<Badge data-testid="billing-provider">Billing: fake</Badge>}>
      <div className="flex flex-col gap-3 p-3">
        <p className="text-[13px] text-text-2">
          This is a simulated checkout for the Pro plan. No card is needed and no money moves; the fake
          provider sends the same signed webhooks Stripe would.
        </p>
        <p className="font-mono text-[12px] text-text-3">{sessionId}</p>
        {status !== "open" ? (
          <p className="text-[13px] text-text-2" role="status">
            This checkout is {status}.
          </p>
        ) : (
          <div className="flex gap-2">
            <Button variant="primary" disabled={busy} onClick={pay}>
              {phase === "paying"
                ? "Paying"
                : phase === "waiting"
                  ? "Waiting for the plan to change"
                  : "Pay with fake card"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => router.push("/billing")}>
              Cancel
            </Button>
          </div>
        )}
        {phase === "waiting" && (
          <p role="status" className="text-[13px] text-text-2">
            Payment received. Waiting for the webhook to move the organization to Pro.
          </p>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-critical">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}
