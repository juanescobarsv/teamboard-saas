import { z } from "zod";
import { isHandledEventType } from "@teamboard/shared/billing";
import { withSystemTx } from "@/db/tx";
import { resolveBillingOrg, scopeToBillingOrg, upsertWebhookEvent } from "@/server/repo/billing";
import { getBillingProvider } from "./index";
import { BILLING_JOB_KIND, drainBillingJobs, requeueFailedEvents } from "./processor";
import { enqueueJob, scheduleBackground } from "./jobs";
import type { BillingProvider } from "./provider";
import { verifySignature } from "./signing";

export type WebhookOutcome =
  | "invalid" // 400: missing header, tampered body, wrong secret, stale timestamp
  | "ignored" // 200: an event type we do not handle (not persisted)
  | "unroutable" // 200: no customer, or one we do not know (not persisted)
  | "received" // 200: persisted and queued
  | "duplicate"; // 200: already persisted: delivery_count moves, and a failed job is queued again

export type WebhookResponse = { status: 200 | 400; outcome: WebhookOutcome; eventId?: string };

export type WebhookDeps = {
  provider?: BillingProvider;
  now?: () => number;
  /** Starts processing after the acknowledgement; default `after()` with a background fallback. */
  schedule?: (task: () => Promise<unknown>) => void;
  /** One line per delivery: outcome and event type, never the payload. */
  log?: (line: Record<string, string>) => void;
};

const CustomerRef = z.object({
  data: z.object({
    object: z.looseObject({ customer: z.union([z.string(), z.object({ id: z.string() })]) }),
  }),
});

export const customerIdOf = (payload: unknown): string | null => {
  const parsed = CustomerRef.safeParse(payload);
  if (!parsed.success) return null;
  const c = parsed.data.data.object.customer;
  return typeof c === "string" ? c : c.id;
};

const defaultLog = (line: Record<string, string>) =>
  process.stdout.write(`${JSON.stringify({ msg: "webhook", ...line })}\n`);

/**
 * The whole body of `POST /api/webhooks/billing` (ADR-018): the route and the fake provider both
 * call it with the RAW body and the signature header.
 *
 * 1. Verify the signature on the raw body (5 minute tolerance). Failure: 400, nothing persisted.
 * 2. Unhandled types and unknown customers: 200, not persisted.
 * 3. One transaction upserts `webhook_events` by event ID and queues a job if the event is new, or
 *    if it is a repeat of one whose attempts all failed.
 * 4. Acknowledge with 200 and drain the job queue after the response.
 */
export async function handleWebhookRequest(
  rawBody: string,
  signature: string | null,
  deps: WebhookDeps = {},
): Promise<WebhookResponse> {
  const provider = deps.provider ?? getBillingProvider();
  const log = deps.log ?? defaultLog;
  const schedule = deps.schedule ?? scheduleBackground;

  const event = verifySignature(rawBody, signature, provider.webhookSecret(), deps.now?.());
  if (!event) {
    log({ outcome: "invalid" });
    return { status: 400, outcome: "invalid" };
  }
  if (!isHandledEventType(event.type)) {
    log({ outcome: "ignored", type: event.type });
    return { status: 200, outcome: "ignored", eventId: event.id };
  }
  const customerId = customerIdOf(event);
  if (!customerId) {
    log({ outcome: "unroutable", type: event.type });
    return { status: 200, outcome: "unroutable", eventId: event.id };
  }

  const result = await withSystemTx(async (tx) => {
    const organizationId = await resolveBillingOrg(tx, provider.name, customerId);
    if (!organizationId) return null;
    const orgTx = await scopeToBillingOrg(tx, organizationId);
    // The payload is stored as received (never logged).
    const { inserted } = await upsertWebhookEvent(orgTx, {
      id: event.id,
      provider: provider.name,
      type: event.type,
      payload: event,
    });
    if (inserted) {
      await enqueueJob(tx, { kind: BILLING_JOB_KIND, organizationId, refId: event.id });
    } else {
      // The provider sends an event again because it wants it processed; if every attempt has
      // failed, nothing else would ever pick it up.
      await requeueFailedEvents(orgTx, event.id);
    }
    return { inserted };
  });

  if (!result) {
    log({ outcome: "unroutable", type: event.type });
    return { status: 200, outcome: "unroutable", eventId: event.id };
  }
  // Also a duplicate: the first delivery's drain may have been lost, and a drain is idempotent.
  schedule(() => drainBillingJobs(provider));
  const outcome = result.inserted ? "received" : "duplicate";
  log({ outcome, type: event.type });
  return { status: 200, outcome, eventId: event.id };
}
