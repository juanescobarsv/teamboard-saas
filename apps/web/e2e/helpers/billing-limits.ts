import { expect, type Locator, type Page } from "@playwright/test";

/** The row of a usage meter (label and "used / max" numeral) by its accessible label. */
export function meterRow(page: Page, label: string): Locator {
  return page.getByRole("meter", { name: label, exact: true }).locator("..").locator("..");
}

export async function expectMeter(page: Page, label: string, used: number, max: number) {
  await expect(meterRow(page, label)).toContainText(`${used} / ${max}`);
}

/** Row of the webhook events table for one event ID. */
export function eventRow(page: Page, eventId: string): Locator {
  return page.getByRole("row").filter({ hasText: eventId });
}

export type EventSnapshot = { ids: string[]; deliveries: Record<string, string> };

/** Event IDs on the billing page and, per event, the text of its Deliveries cell. */
export async function readEvents(page: Page): Promise<EventSnapshot> {
  const buttons = page.getByRole("button", { name: /^Redeliver / });
  await expect(buttons.first()).toBeVisible();
  const labels = await buttons.evaluateAll((els) =>
    els.map((e) => e.getAttribute("aria-label") ?? ""),
  );
  const ids = labels.map((l) => l.replace(/^Redeliver /, "")).sort();
  const deliveries: Record<string, string> = {};
  for (const id of ids) {
    deliveries[id] = (await eventRow(page, id).getByRole("cell").nth(4).innerText()).trim();
  }
  return { ids, deliveries };
}
