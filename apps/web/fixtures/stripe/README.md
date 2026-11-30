# Stripe contract fixtures

These six events are transcribed by hand from Stripe's public API reference (event envelope, Checkout Session, Subscription, Subscription Item and Invoice objects). They were NOT captured from a Stripe account: the project has no Stripe account, and no key, secret or real identifier is committed (IDs are `*_fixture_*` placeholders, the organization is `org_fixture_0001`).

- API version: `2026-11-18.endive`, the value of `Stripe.API_VERSION` in the pinned SDK (`stripe` 23.2.0). `contract.test.ts` fails if a fixture's `api_version` or this line drifts from the SDK.
- Transcribed on 2026-11-29.
- Only the fields the handler could plausibly read are kept, in the 2025+ shape: the period end lives on the subscription item, and an invoice points at its subscription through `parent.subscription_details.subscription`.

What the contract test pins (`../../src/server/billing/__suites__/contract.test.ts`):

1. each fixture is accepted by the handler's envelope schemas and verifies through `Stripe.webhooks.constructEvent`;
2. the fake provider's payloads type-check against the SDK's event types;
3. every key path the webhook handler and processor read exists in the fixture and in the fake's payload.

Replace these files with real captures (`stripe trigger`, test mode) when a Stripe account exists, and keep this README honest.
