"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  cancelSubscription,
  redeliverBillingEvent,
  resumeSubscription,
  retryBillingJobs,
  startBillingCheckout,
} from "@/app/_actions/billing";
import { Badge, Button, EmptyState, Meter, Panel, StatusBadge } from "@/components/ui";
import { EventsTable } from "./events-table";
import {
  formatUtc,
  PLAN_NAME,
  providerLabel,
  type BillingEvent,
  type BillingOverview,
} from "./format";

const MESSAGES: Record<string, string> = {
  conflict: "That is not possible in the current state of the subscription.",
  unavailable: "The billing provider is unavailable. Try again shortly.",
  rate_limited: "The billing provider is busy. Try again shortly.",
  forbidden: "Only the owner can manage billing.",
  not_found: "That item no longer exists.",
};

type Outcome = { ok: boolean; error?: { code: string }; data?: unknown };

export function BillingView({
  overview,
  events,
}: {
  overview: BillingOverview;
  events: BillingEvent[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | undefined>();
  const isPro = overview.plan === "pro";

  function run(call: () => Promise<Outcome>, then?: (data: unknown) => void) {
    setMessage(undefined);
    start(async () => {
      const res = await call();
      if (!res.ok) {
        setMessage(MESSAGES[res.error?.code ?? ""] ?? "Something went wrong. Try again.");
        return;
      }
      then?.(res.data);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title="Plan"
        actions={<Badge data-testid="billing-provider">{providerLabel(overview.provider)}</Badge>}
      >
        <div className="flex flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold text-text" data-testid="billing-plan">
              {PLAN_NAME[overview.plan]}
            </span>
            {isPro && overview.cancelAtPeriodEnd ? (
              <StatusBadge status="warning">
                Cancels {formatUtc(overview.currentPeriodEnd)}
              </StatusBadge>
            ) : isPro ? (
              <StatusBadge status="good">
                {overview.status === "past_due" ? "Past due" : "Active"}
              </StatusBadge>
            ) : null}
          </div>
          {isPro && !overview.cancelAtPeriodEnd && overview.currentPeriodEnd && (
            <p className="text-[13px] text-text-2">
              Renews {formatUtc(overview.currentPeriodEnd)}.
            </p>
          )}
          {isPro && overview.cancelAtPeriodEnd && (
            <p className="text-[13px] text-text-2">
              Your subscription stays Pro until the end of the period, then the organization returns
              to Free.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!isPro && (
              <Button
                variant="primary"
                disabled={pending}
                onClick={() =>
                  run(
                    () => startBillingCheckout({}),
                    (d) => router.push((d as { url: string }).url),
                  )
                }
              >
                Upgrade to Pro
              </Button>
            )}
            {isPro && overview.hasSubscription && !overview.cancelAtPeriodEnd && (
              <Button
                variant="danger"
                disabled={pending}
                onClick={() => run(() => cancelSubscription({}))}
              >
                Cancel at period end
              </Button>
            )}
            {isPro && overview.hasSubscription && overview.cancelAtPeriodEnd && (
              <Button
                variant="primary"
                disabled={pending}
                onClick={() => run(() => resumeSubscription({}))}
              >
                Resume subscription
              </Button>
            )}
          </div>
          {message && (
            <p role="alert" className="text-[13px] text-critical">
              {message}
            </p>
          )}
        </div>
      </Panel>

      <Panel title="Usage">
        <div className="grid gap-4 p-3 sm:grid-cols-3">
          <Meter label="Seats" value={overview.usage.seats.used} max={overview.usage.seats.limit} />
          <Meter
            label="Boards"
            value={overview.usage.boards.used}
            max={overview.usage.boards.limit}
          />
          <Meter
            label="AI actions this month"
            value={overview.usage.aiActions.used}
            max={overview.usage.aiActions.limit}
          />
        </div>
      </Panel>

      <Panel
        title="Webhook events"
        actions={
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => run(() => retryBillingJobs({}))}
          >
            Retry due jobs
          </Button>
        }
      >
        {events.length === 0 ? (
          <EmptyState
            title="No events yet"
            description="Events appear here after a checkout or a subscription change."
          />
        ) : (
          <EventsTable
            events={events}
            busy={pending}
            onRedeliver={
              overview.provider === "fake"
                ? (id) => run(() => redeliverBillingEvent({ eventId: id }))
                : undefined
            }
          />
        )}
      </Panel>
    </div>
  );
}
