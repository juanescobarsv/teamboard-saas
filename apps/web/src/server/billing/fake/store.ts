import { and, eq } from "drizzle-orm";
import type { SubscriptionStatus } from "@teamboard/shared/billing";
import type { Db } from "@/db/client";
import { fakeBillingObjects } from "@/db/schema/system";

export type FakeKind = "customer" | "checkout_session" | "subscription" | "invoice" | "event";

export type FakeCustomer = { id: string; organizationId: string | null; name: string | null };
export type FakeSession = {
  id: string;
  customerId: string;
  organizationId: string;
  status: "open" | "complete" | "expired";
  subscriptionId: string | null;
  successUrl: string;
  cancelUrl: string;
};
export type FakeSubscription = {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  /** Epoch milliseconds, or null. */
  currentPeriodEnd: number | null;
  created: number;
};

/** The fake provider's "remote" state: rows of `fake_billing_objects`, shared by every instance. */
export class FakeStore {
  constructor(private readonly db: Db) {}

  async get<T>(kind: FakeKind, id: string): Promise<T | null> {
    const [row] = await this.db
      .select({ data: fakeBillingObjects.data })
      .from(fakeBillingObjects)
      .where(and(eq(fakeBillingObjects.kind, kind), eq(fakeBillingObjects.id, id)));
    return row ? (row.data as T) : null;
  }

  async put(kind: FakeKind, id: string, data: object): Promise<void> {
    await this.db
      .insert(fakeBillingObjects)
      .values({ id, kind, data })
      .onConflictDoUpdate({
        target: fakeBillingObjects.id,
        set: { data, updatedAt: new Date() },
      });
  }

  async listByKind<T>(kind: FakeKind): Promise<T[]> {
    const rows = await this.db
      .select({ data: fakeBillingObjects.data })
      .from(fakeBillingObjects)
      .where(eq(fakeBillingObjects.kind, kind));
    return rows.map((r) => r.data as T);
  }
}
