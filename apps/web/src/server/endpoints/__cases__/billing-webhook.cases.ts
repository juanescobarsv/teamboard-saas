import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import { signPayload } from "@/server/billing/signing";
import { setBillingProvider } from "@/server/billing";
import { settleBackground } from "@/server/billing/jobs";
import { defineCases } from "../__suites__/cases";
import { billingWebhook } from "../billing-webhook";

const post = (raw: string, signature: string | null) =>
  billingWebhook.handler(
    new Request("http://localhost:3000/api/webhooks/billing", {
      method: "POST",
      body: raw,
      headers: signature ? { "stripe-signature": signature } : {},
    }),
  );

export default defineCases("billing-webhook", {
  "billing.webhook": {
    input: () => ({}),
    isolation: "public",
    // Signature cases: nothing is persisted for a bad signature, and a valid event for
    // organization a's customer touches organization a only.
    check: async (w) => {
      setBillingProvider(); // the provider is rebuilt from env (the harness sets the secret)
      const secret = process.env.BILLING_FAKE_WEBHOOK_SECRET!;
      const event = (customer: string) =>
        JSON.stringify({
          id: `evt_case_${randomBytes(6).toString("hex")}`,
          object: "event",
          type: "customer.subscription.updated",
          data: { object: { id: "sub_case", customer } },
        });
      const before = { a: await w.counts(w.a.id), b: await w.counts(w.b.id) };

      const raw = event(w.a.customer.id);
      const good = signPayload(raw, secret);
      expect((await post(raw, null)).status).toBe(400);
      expect((await post(`${raw} `, good)).status).toBe(400);
      expect((await post(raw, signPayload(raw, randomBytes(18).toString("hex")))).status).toBe(400);
      expect((await post(raw, signPayload(raw, secret, Date.now() - 400_000))).status).toBe(400);
      expect(await w.counts(w.a.id)).toEqual(before.a);

      expect((await post(raw, good)).status).toBe(200);
      await settleBackground();
      const after = { a: await w.counts(w.a.id), b: await w.counts(w.b.id) };
      expect(after.a.webhook_events).toBe(before.a.webhook_events! + 1);
      expect(after.b).toEqual(before.b);
    },
  },
});
