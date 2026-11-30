# Billing: fake provider and Stripe Test Mode

Billing goes through `BillingProvider` (`apps/web/src/server/billing/provider.ts`). The deployed demo
keeps `BILLING_PROVIDER=fake`. The `stripe` adapter runs only on a developer machine with test keys
(live keys are refused by `parseEnv` and by the live suite).

## Verified against Stripe Test Mode (2026-11-30)

`apps/web/src/server/billing/__suites__/stripe-live.test.ts`: 12 of 12 tests passed in each of 2
consecutive runs (about 15 s per run). All Stripe objects were created in test mode and deleted at the end.

| Area                     | What ran against Stripe                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer and checkout    | `createCustomer`; `createCheckoutSession` returns an open hosted session (`checkout.stripe.com`), same session for a repeat call in the same minute; `retrieveCheckoutSession`; null for unknown session and subscription IDs |
| Subscription             | Created with `pm_card_visa` and the Pro price; `retrieveSubscription` projection; a second checkout while one is live is refused (`Conflict`)                                                                                 |
| Cancel and resume        | `cancelSubscription` and `resumeSubscription` change `cancel_at_period_end`; the `customer.subscription.updated` events reach the `subscriptions` row                                                                         |
| Plan-limit lift          | Free to Pro happens once per subscription (one audit row), across cancel, resume, replays and out-of-order delivery; `customer.subscription.deleted` returns the plan to Free                                                 |
| Webhooks                 | Delivered by `stripe listen` to a local server on `/api/webhooks/billing` that calls the app's route handler; every real delivery verifies with the SDK on the raw body                                                       |
| Idempotency and ordering | Every real event replayed: all `duplicate`, rows unchanged. One organization's events fed newest first after wiping its rows: same final state, one lift                                                                      |
| Tamper                   | Appended byte, changed event ID, wrong secret, missing header: 400 and nothing persisted                                                                                                                                      |

Not covered against Stripe: paying on the hosted Checkout page (needs a browser; the subscription is
created through the API instead, so `checkout.session.completed` is not exercised live), test clocks
(period renewal), and Stripe's retry schedule. The fake covers these: `checkout.session.completed`
payloads from the recorded fixtures in `fixtures/stripe/`, named sequences (upgrade, payment failure,
cancellation), 20+ seeded shuffles per lifecycle, crash and retry, and the latency gate. See the
`__suites__` directory.

## Reproduce

Needs the Stripe CLI (logged in), a Stripe test key, and a local Postgres.

```sh
docker run -d --name tb-live-db -e POSTGRES_USER=teamboard -e POSTGRES_PASSWORD=teamboard \
  -e POSTGRES_DB=teamboard -p 127.0.0.1:5497:5432 pgvector/pgvector:pg17
export DATABASE_URL_TEST=postgres://teamboard:teamboard@127.0.0.1:5497/teamboard
pnpm --filter @teamboard/shared build
pnpm test:stripe-live
```

`scripts/stripe-live.sh` reads `STRIPE_SECRET_KEY_TEST` (set it yourself, or it is read through the
factory's `with-secret.sh`, override with `WITH_SECRET_SH`). `apps/web/scripts/stripe-live.ts` then:

1. refuses anything but an `sk_test_` or `rk_test_` key;
2. finds or creates the Pro price with lookup key `teamboard_pro_monthly_test` unless `STRIPE_PRICE_PRO` is set;
3. uses the signing secret printed by `stripe listen --print-secret` (the secret the CLI signs with);
4. runs only the live suite with `STRIPE_LIVE=1`.

Without `STRIPE_LIVE=1` the suite is skipped, so `pnpm test` and CI never touch Stripe. No secret is
printed, written to disk or added to Vercel.
