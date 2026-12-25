import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const actions = vi.hoisted(() => ({
  cancelSubscription: vi.fn(),
  redeliverBillingEvent: vi.fn(),
  resumeSubscription: vi.fn(),
  retryBillingJobs: vi.fn(),
  startBillingCheckout: vi.fn(),
  completeBillingFakeCheckout: vi.fn(),
  getBillingOverview: vi.fn(),
}));
vi.mock("@/app/_actions/billing", () => actions);

import { BillingView } from "./billing-view";
import { CheckoutClient } from "./checkout-client";
import type { BillingEvent, BillingOverview } from "./format";

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(actions)) fn.mockResolvedValue({ ok: true, data: {} });
});

const overview = (over: Partial<BillingOverview> = {}): BillingOverview => ({
  plan: "free",
  status: "active",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  hasSubscription: false,
  provider: "fake",
  usage: {
    seats: { used: 3, limit: 3 },
    boards: { used: 1, limit: 2 },
    aiActions: { used: 4, limit: 10 },
  },
  ...over,
});

const event = (over: Partial<BillingEvent> = {}): BillingEvent => ({
  id: "evt_1",
  type: "invoice.paid",
  status: "processed",
  attempts: 1,
  deliveryCount: 1,
  hasError: false,
  receivedAt: "2026-11-29T20:25:00.000Z",
  processedAt: "2026-11-29T20:25:01.000Z",
  ...over,
});

describe("BillingView", () => {
  it("shows the Free plan, the usage meters and the provider label", () => {
    render(<BillingView overview={overview()} events={[]} />);
    expect(screen.getByTestId("billing-plan").textContent).toBe("Free");
    expect(screen.getByTestId("billing-provider").textContent).toBe("Billing: fake");
    expect(screen.getByRole("meter", { name: "Seats" }).getAttribute("aria-valuenow")).toBe("3");
    expect(screen.getByRole("meter", { name: "Boards" })).toBeTruthy();
    expect(screen.getByRole("meter", { name: "AI actions this month" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel at period end" })).toBeNull();
    expect(screen.getByText("No events yet")).toBeTruthy();
  });

  it("upgrade starts a checkout and navigates to its URL", async () => {
    actions.startBillingCheckout.mockResolvedValue({
      ok: true,
      data: { url: "/billing/checkout/cs_1" },
    });
    render(<BillingView overview={overview()} events={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/billing/checkout/cs_1"));
  });

  it("Pro offers cancel; once cancelling it offers resume and says the plan stays Pro", async () => {
    const pro = overview({
      plan: "pro",
      hasSubscription: true,
      currentPeriodEnd: "2026-12-29T00:00:00.000Z",
    });
    const { rerender } = render(<BillingView overview={pro} events={[]} />);
    expect(screen.getByText("Renews 2026-12-29 00:00 UTC.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel at period end" }));
    await waitFor(() => expect(actions.cancelSubscription).toHaveBeenCalled());

    rerender(<BillingView overview={{ ...pro, cancelAtPeriodEnd: true }} events={[]} />);
    expect(screen.getByTestId("billing-plan").textContent).toBe("Pro");
    expect(screen.getByText(/stays Pro until the end of the period/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume subscription" }));
    await waitFor(() => expect(actions.resumeSubscription).toHaveBeenCalled());
  });

  it("shows a message for a failed action", async () => {
    actions.startBillingCheckout.mockResolvedValue({ ok: false, error: { code: "conflict" } });
    render(<BillingView overview={overview()} events={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not possible/);
  });

  it("events table: status icon plus label, attempts, deliveries, duplicate mark, redeliver", async () => {
    render(
      <BillingView
        overview={overview()}
        events={[
          event(),
          event({
            id: "evt_2",
            status: "received",
            attempts: 2,
            hasError: true,
            processedAt: null,
          }),
          event({ id: "evt_3", status: "failed", attempts: 5, deliveryCount: 2 }),
        ]}
      />,
    );
    const badges = [...document.querySelectorAll("[data-status]")].map((b) => [
      b.getAttribute("data-status"),
      b.textContent,
    ]);
    expect(badges).toEqual([
      ["good", "Processed"],
      ["warning", "Retrying"],
      ["critical", "Failed"],
    ]);
    expect(screen.getAllByTestId("duplicate-badge")).toHaveLength(1);
    expect(screen.getByText("evt_1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Redeliver evt_3" }));
    await waitFor(() =>
      expect(actions.redeliverBillingEvent).toHaveBeenCalledWith({ eventId: "evt_3" }),
    );
    // The buttons are disabled while the first action's transition is pending.
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Retry due jobs" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry due jobs" }));
    await waitFor(() => expect(actions.retryBillingJobs).toHaveBeenCalled());
  });

  it("offers no redelivery on the stripe provider and labels it", () => {
    render(<BillingView overview={overview({ provider: "stripe" })} events={[event()]} />);
    expect(screen.getByTestId("billing-provider").textContent).toBe("Billing: Stripe test");
    expect(screen.queryByRole("button", { name: /Redeliver/ })).toBeNull();
  });
});

describe("CheckoutClient", () => {
  it("pays, polls the overview until Pro and returns to the billing page", async () => {
    actions.getBillingOverview
      .mockResolvedValueOnce({ ok: true, data: { plan: "free" } })
      .mockResolvedValue({ ok: true, data: { plan: "pro" } });
    render(<CheckoutClient sessionId="cs_1" status="open" />);
    expect(screen.getByTestId("billing-provider").textContent).toBe("Billing: fake");
    fireEvent.click(screen.getByRole("button", { name: "Pay with fake card" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/billing"), { timeout: 5000 });
    expect(actions.completeBillingFakeCheckout).toHaveBeenCalledWith({ sessionId: "cs_1" });
    expect(actions.getBillingOverview.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(refresh).toHaveBeenCalled();
  }, 15_000);

  it("reports a used session and offers no payment for a completed one", async () => {
    actions.completeBillingFakeCheckout.mockResolvedValue({
      ok: false,
      error: { code: "conflict" },
    });
    const { unmount } = render(<CheckoutClient sessionId="cs_1" status="open" />);
    fireEvent.click(screen.getByRole("button", { name: "Pay with fake card" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/already used/);
    unmount();
    render(<CheckoutClient sessionId="cs_2" status="complete" />);
    expect(screen.queryByRole("button", { name: "Pay with fake card" })).toBeNull();
  });
});
