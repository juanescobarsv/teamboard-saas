import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env";
import { demoSignIn, expect, test } from "./fixtures";

/** H2: 0 serious or critical axe violations on the main pages, in both themes (cookie-driven). */
const THEMES = ["light", "dark"] as const;

async function setTheme(page: Page, theme: (typeof THEMES)[number]) {
  await page.context().addCookies([{ name: "tb-theme", value: theme, url: E2E_ORIGIN }]);
}

async function expectNoSeriousViolations(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const summary = bad.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
  );
  expect(summary, `${label}: ${summary.join("\n")}`).toEqual([]);
}

for (const theme of THEMES) {
  test(`axe: sign-in, ${theme}`, async ({ page }) => {
    await setTheme(page, theme);
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expectNoSeriousViolations(page, `sign-in ${theme}`);
  });

  test(`axe: board, members, billing, audit, ${theme}`, async ({ page }) => {
    await setTheme(page, theme);
    await demoSignIn(page, "avery", "acme");
    await page
      .getByRole("link", { name: /Q4 Launch/ })
      .first()
      .click();
    await page.waitForURL(/\/boards\/.+/);
    await expect(page.getByTestId("task-card").first()).toBeVisible();
    await expect(page.getByTestId("connection-status")).toHaveText("Live");
    await expectNoSeriousViolations(page, `board ${theme}`);

    await page.goto("/members");
    await expect(page.getByRole("table")).toBeVisible();
    await expectNoSeriousViolations(page, `members ${theme}`);

    await page.goto("/billing");
    await expect(page.getByTestId("billing-plan")).toBeVisible();
    await expectNoSeriousViolations(page, `billing ${theme}`);

    await page.goto("/audit");
    await expect(page.getByRole("table")).toBeVisible();
    await expectNoSeriousViolations(page, `audit ${theme}`);
  });
}
