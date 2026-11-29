import { Unavailable } from "@teamboard/shared/errors";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { createFakeProvider, FakeBillingProvider } from "./fake";
import type { BillingProvider } from "./provider";

export type { BillingProvider } from "./provider";

let cached: BillingProvider | undefined;

/**
 * The provider selected by `BILLING_PROVIDER`. The fake's deliveries go straight into
 * `handleWebhookRequest` in process (ADR-018); the import is lazy because `webhook.ts` imports
 * this module.
 */
export function getBillingProvider(): BillingProvider {
  if (cached) return cached;
  const env = getEnv();
  if (env.BILLING_PROVIDER === "stripe") {
    // The Stripe provider arrives with T31; until then the slot answers `unavailable`.
    throw new Unavailable("the stripe billing provider is not available yet");
  }
  cached = createFakeProvider({
    db: getDb(),
    secret: env.BILLING_FAKE_WEBHOOK_SECRET!,
    sink: async (rawBody, signature) => {
      const { handleWebhookRequest } = await import("./webhook");
      const res = await handleWebhookRequest(rawBody, signature);
      return { status: res.status };
    },
  });
  return cached;
}

/** The fake provider with its control surface (checkout page, failed payment, redeliver). */
export function getFakeBilling(): FakeBillingProvider {
  const provider = getBillingProvider();
  if (!(provider instanceof FakeBillingProvider)) {
    throw new Unavailable("the fake billing controls need BILLING_PROVIDER=fake");
  }
  return provider;
}

/** Test hook: replace (or with no argument, drop) the cached provider. */
export function setBillingProvider(provider?: BillingProvider): void {
  cached = provider;
}
