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

/** The `t=` value of a signature header (the last one wins, as in the Stripe SDK), or null. */
function headerTimestamp(header: string): number | null {
  let t: number | null = null;
  for (const item of header.split(",")) {
    const [key, value] = item.split("=");
    if (key === "t") t = Number.parseInt(value ?? "", 10);
  }
  return t === null || Number.isNaN(t) ? null : t;
}

/**
 * Verifies the signature on the RAW body and returns the parsed event, or null when the header is
 * missing, the body was altered, the secret is wrong or the timestamp is more than the tolerance
 * away from now. The SDK only rejects old timestamps; a signature dated in the future would stay
 * replayable for as long as it takes the clock to catch up, so that side is checked here.
 */
export function verifySignature(
  rawBody: string,
  header: string | null,
  secret: string,
  receivedAtMs: number = Date.now(),
): Stripe.Event | null {
  if (!header) return null;
  const signedAt = headerTimestamp(header);
  if (signedAt === null) return null;
  if (signedAt - Math.floor(receivedAtMs / 1000) > WEBHOOK_TOLERANCE_SECONDS) return null;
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
