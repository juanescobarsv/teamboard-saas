import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import Stripe from "stripe";
import { HANDLED_EVENT_TYPES, type HandledEventType } from "@teamboard/shared/billing";
import {
  buildEvent,
  invoiceObject,
  sessionObject,
  subscriptionObject,
  type HandledStripeEvent,
} from "../fake/events";
import type { FakeSession, FakeSubscription } from "../fake/store";
import { referencesOf } from "../processor";
import { signPayload, verifySignature } from "../signing";
import { customerIdOf } from "../webhook";

// Billing contract (PRD metric: 6 of 6). No network and no Stripe key: the fixtures are
// transcribed from the public API reference (see fixtures/stripe/README.md).

const FIXTURES = join(__dirname, "../../../../fixtures/stripe");
const fixture = (type: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, `${type}.json`), "utf8"));

const NOW = Date.UTC(2026, 10, 29);
const sub: FakeSubscription = {
  id: "sub_fake_1",
  customerId: "cus_fake_1",
  status: "active",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: NOW + 30 * 86_400_000,
  created: NOW,
};
const session: FakeSession = {
  id: "cs_fake_1",
  customerId: "cus_fake_1",
  organizationId: "org_fake_1",
  status: "complete",
  subscriptionId: sub.id,
  successUrl: "/billing",
  cancelUrl: "/billing",
};

/** The fake's payload for each handled type, typed against the SDK's own event types. */
const fakeEvents: { [T in HandledEventType]: Extract<HandledStripeEvent, { type: T }> } = {
  "checkout.session.completed": buildEvent(
    "checkout.session.completed",
    sessionObject(session),
    NOW,
  ),
  "customer.subscription.created": buildEvent(
    "customer.subscription.created",
    subscriptionObject(sub),
    NOW,
  ),
  "customer.subscription.updated": buildEvent(
    "customer.subscription.updated",
    subscriptionObject(sub),
    NOW,
  ),
  "customer.subscription.deleted": buildEvent(
    "customer.subscription.deleted",
    subscriptionObject(sub),
    NOW,
  ),
  "invoice.paid": buildEvent("invoice.paid", invoiceObject(sub, true), NOW),
  "invoice.payment_failed": buildEvent("invoice.payment_failed", invoiceObject(sub, false), NOW),
};
// Compile-time guarantee: the `satisfies DeepPartial<Stripe.X>` clauses in fake/events.ts check the
// value types of every builder (a wrong status or key type fails `tsc`). The assignment below only
// documents that the fake events are usable where an SDK event is expected.
const asSdkEvents: Stripe.Event[] = Object.values(fakeEvents);

/**
 * Every key path the handler (`customerIdOf`, `verifySignature`) and the processor (`referencesOf`)
 * read, per type (looseObject schemas copy unknown keys, so reads cannot be recorded by a proxy; keep
 * this list in step with `customerIdOf` and `referencesOf`, which the tests below also execute).
 * The invoice's subscription is read from either of two places (older and 2025+ API shapes).
 */
const COMMON = ["id", "type", "data", "data.object", "data.object.id", "data.object.customer"];
const READ_PATHS: Record<HandledEventType, { all: string[]; anyOf?: string[] }> = {
  "checkout.session.completed": { all: [...COMMON, "data.object.subscription"] },
  "customer.subscription.created": { all: COMMON },
  "customer.subscription.updated": { all: COMMON },
  "customer.subscription.deleted": { all: COMMON },
  "invoice.paid": {
    all: COMMON,
    anyOf: ["data.object.subscription", "data.object.parent.subscription_details.subscription"],
  },
  "invoice.payment_failed": {
    all: COMMON,
    anyOf: ["data.object.subscription", "data.object.parent.subscription_details.subscription"],
  },
};

const has = (obj: unknown, path: string): boolean => {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !(key in cur)) return false;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur !== undefined;
};

describe("billing contract: 6 of 6 handled types", () => {
  it("covers exactly the handled types", () => {
    expect(Object.keys(fakeEvents).sort()).toEqual([...HANDLED_EVENT_TYPES].sort());
    expect(asSdkEvents).toHaveLength(HANDLED_EVENT_TYPES.length);
  });

  it("fixtures are labelled with the SDK's API version", () => {
    const readme = readFileSync(join(FIXTURES, "README.md"), "utf8");
    expect(readme).toContain(Stripe.API_VERSION);
    expect(readme).toContain("transcribed");
    for (const type of HANDLED_EVENT_TYPES) {
      expect(fixture(type)).toMatchObject({
        type,
        api_version: Stripe.API_VERSION,
        livemode: false,
      });
    }
  });

  describe.each(HANDLED_EVENT_TYPES)("%s", (type) => {
    const secret = `whsec_${randomBytes(18).toString("hex")}`;

    it("the fixture passes the handler's envelope schemas and the SDK's signature check", () => {
      const raw = JSON.stringify(fixture(type));
      const verified = verifySignature(raw, signPayload(raw, secret), secret);
      expect(verified?.type).toBe(type);
      expect(customerIdOf(verified)).toBe("cus_fixture_0001");
      const refs = referencesOf(verified);
      expect(refs?.objectId).toBeTruthy();
      if (type.startsWith("invoice.") || type === "checkout.session.completed") {
        expect(refs?.subscriptionId).toBe("sub_fixture_0001");
      }
    });

    it("the fake's payload passes the same schemas", () => {
      const event = fakeEvents[type];
      const raw = JSON.stringify(event);
      expect(verifySignature(raw, signPayload(raw, secret), secret)?.type).toBe(type);
      expect(customerIdOf(event)).toBe("cus_fake_1");
      expect(referencesOf(event)?.objectId).toBeTruthy();
    });

    it("every key path the code reads exists in the fixture and in the fake", () => {
      const spec = READ_PATHS[type];
      for (const [label, payload] of [
        ["fixture", fixture(type)],
        ["fake", fakeEvents[type]],
      ] as const) {
        for (const path of spec.all) expect(has(payload, path), `${label}: ${path}`).toBe(true);
        if (spec.anyOf) {
          expect(
            spec.anyOf.some((p) => has(payload, p)),
            `${label}: one of ${spec.anyOf.join(" | ")}`,
          ).toBe(true);
        }
      }
    });
  });
});
