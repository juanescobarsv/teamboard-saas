import Stripe from "stripe";

/** Seconds a signed delivery stays valid (architecture 3c). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/** Signs the raw body the way Stripe does: `t=<unix>,v1=<hmac>`. */
export function signPayload(rawBody: string, secret: string, atMs: number = Date.now()): string {
  return Stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
    timestamp: Math.floor(atMs / 1000),
  });
}

/**
 * Verifies the signature on the RAW body and returns the parsed event, or null when the header is
 * missing, the body was altered, the secret is wrong or the timestamp is outside the tolerance.
 */
export function verifySignature(
  rawBody: string,
  header: string | null,
  secret: string,
  receivedAtMs: number = Date.now(),
): Stripe.Event | null {
  if (!header) return null;
  try {
    return Stripe.webhooks.constructEvent(
      rawBody,
      header,
      secret,
      WEBHOOK_TOLERANCE_SECONDS,
      undefined,
      receivedAtMs,
    );
  } catch {
    return null;
  }
}
