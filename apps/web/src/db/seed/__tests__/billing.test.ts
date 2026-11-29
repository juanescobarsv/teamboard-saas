import { describe, expect, it } from "vitest";
import { SEED_ORGS } from "@/lib/seed-manifest";
import { buildBillingRows } from "../billing";

describe("seed billing rows agree with the fake provider's objects", () => {
  const ref = new Date("2026-11-01T12:00:00Z");
  const rows = buildBillingRows(ref, { acme: 3, globex: 10 });
  const fake = (id: string) => rows.fakeBillingObjects.find((o) => o.id === id);

  it("has a fake customer for every linked customer", () => {
    for (const link of rows.billingCustomers) {
      expect(fake(link.customerId)).toMatchObject({
        kind: "customer",
        data: { id: link.customerId, organizationId: link.organizationId },
      });
    }
  });

  it("has Acme's active subscription, matching the subscriptions row", () => {
    const row = rows.subscriptions.find((s) => s.organizationId === SEED_ORGS.acme.id)!;
    expect(row.subscriptionId).toBe("sub_seed_acme");
    expect(fake("sub_seed_acme")).toMatchObject({
      kind: "subscription",
      data: {
        customerId: "cus_seed_acme",
        status: "active",
        cancelAtPeriodEnd: false,
        currentPeriodEnd: row.currentPeriodEnd!.getTime(),
      },
    });
  });

  it("gives the free organization a customer and no subscription", () => {
    expect(fake("cus_seed_globex")).toBeDefined();
    expect(rows.fakeBillingObjects.filter((o) => o.kind === "subscription")).toHaveLength(1);
  });
});
