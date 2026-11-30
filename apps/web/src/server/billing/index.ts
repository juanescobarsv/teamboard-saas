import { Unavailable } from "@teamboard/shared/errors";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { createFakeProvider, FakeBillingProvider } from "./fake";
import { createStripeProvider } from "./stripe";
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
    // `parseEnv` already demands all three Stripe variables for this provider.
    cached = createStripeProvider({
      STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY!,
      STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET!,
      STRIPE_PRICE_PRO: env.STRIPE_PRICE_PRO!,
    });
    return cached;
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
