import { setBillingProvider } from "@/server/billing";
import { defineCases } from "../__suites__/cases";

// The isolation suite closes and reopens the database pool between its two passes; a provider
// cached from the first pass would hold the closed one.
const fresh = <T>(value: T): T => {
  setBillingProvider();
  return value;
};

// Organization b's owner replays organization a's IDs. The harness customers are not in the fake
// provider's store, so calls that reach the provider may answer `not_found`/`conflict` by design;
// the real flows run in billing.db.test.ts.
export default defineCases("billing", {
  "billing.overview": { input: () => ({}), isolation: "own_only" },
  "billing.listEvents": { input: () => ({}), isolation: "own_only" },
  "billing.startCheckout": {
    input: () => fresh({}),
    isolation: "own_only",
    alsoAllow: ["not_found", "conflict"],
  },
  "billing.completeFakeCheckout": {
    input: () => fresh({ sessionId: "cs_fake_not_ours" }),
    isolation: "not_found",
  },
  "billing.cancel": {
    input: () => fresh({}),
    isolation: "own_only",
    alsoAllow: ["conflict", "not_found"],
  },
  "billing.resume": {
    input: () => fresh({}),
    isolation: "own_only",
    alsoAllow: ["conflict", "not_found"],
  },
  "billing.redeliver": {
    input: (w) => fresh({ eventId: w.a.webhookEvent.id }),
    isolation: "not_found",
  },
  "billing.retryJobs": { input: () => ({}), isolation: "own_only" },
});
