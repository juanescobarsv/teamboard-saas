/** Deterministic UTC timestamp for server and client renders ("2026-11-29 20:25 UTC"). */
export const formatUtc = (iso: string | null): string =>
  iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "-";

export const PLAN_NAME = { free: "Free", pro: "Pro" } as const;

export type BillingOverview = {
  plan: "free" | "pro";
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  hasSubscription: boolean;
  provider: "fake" | "stripe";
  usage: Record<"seats" | "boards" | "aiActions", { used: number; limit: number }>;
};

export type BillingEvent = {
  id: string;
  type: string;
  status: "received" | "processed" | "failed";
  attempts: number;
  deliveryCount: number;
  hasError: boolean;
  receivedAt: string;
  processedAt: string | null;
};

export const providerLabel = (p: BillingOverview["provider"]) =>
  p === "fake" ? "Billing: fake" : "Billing: Stripe test";
