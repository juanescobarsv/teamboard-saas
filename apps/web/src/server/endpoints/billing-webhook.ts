import { z } from "zod";
import { handleWebhookRequest } from "@/server/billing/webhook";
import { defineRoute } from "@/server/kit/endpoint";

/**
 * `POST /api/webhooks/billing`: public, authenticated by the provider's signature (no session, no
 * origin check). It reads only the raw text and the signature header, then hands both to
 * `handleWebhookRequest`, the same function the fake provider calls in process.
 */
export const billingWebhook = defineRoute({
  id: "billing.webhook",
  method: "POST",
  access: { kind: "public", auth: "signature" },
  params: z.object({}),
  handler: async (_ctx, _tx, _params, meta) => {
    const request = meta.request!;
    const rawBody = await request.text();
    const signature = request.headers.get("stripe-signature");
    const res = await handleWebhookRequest(rawBody, signature);
    return Response.json(res.status === 200 ? { received: true } : { error: "invalid_signature" }, {
      status: res.status,
    });
  },
});
