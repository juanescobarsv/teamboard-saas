import { randomBytes } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import {
  DEMO_USERS_BY_ORG,
  SEED_ORGS,
  SEED_USERS,
  type SeedOrgKey,
  type SeedUserKey,
} from "../src/lib/seed-manifest";
import { E2E_ORIGIN } from "./env";

type Fixtures = {
  /** `n` pages, each in its own browser context (own cookies), closed after the test. */
  sessions: (n: number) => Promise<Page[]>;
};

export const test = base.extend<Fixtures>({
  sessions: async ({ browser }, provide) => {
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    await provide(async (n) => {
      const pages: Page[] = [];
      for (let i = 0; i < n; i++) {
        const ctx = await browser.newContext({ baseURL: E2E_ORIGIN });
        contexts.push(ctx);
        pages.push(await ctx.newPage());
      }
      return pages;
    });
    await Promise.all(contexts.map((c) => c.close()));
  },
});

export { expect };

function orgAndRole(userKey: SeedUserKey, org?: SeedOrgKey) {
  for (const [orgKey, roles] of Object.entries(DEMO_USERS_BY_ORG) as [
    SeedOrgKey,
    Record<string, SeedUserKey>,
  ][]) {
    if (org && orgKey !== org) continue;
    for (const [role, key] of Object.entries(roles)) {
      if (key === userKey) return { org: orgKey, role };
    }
  }
  throw new Error(`${userKey} has no demo button${org ? ` in ${org}` : ""}`);
}

/** One-click demo sign-in as a seeded user; resolves once the app has navigated to `/boards`. */
export async function demoSignIn(page: Page, userKey: SeedUserKey, org?: SeedOrgKey) {
  const target = orgAndRole(userKey, org);
  await page.goto("/sign-in");
  await page.getByTestId(`demo-${target.org}-${target.role}`).click();
  await page.waitForURL(/\/boards/);
  return { ...target, email: SEED_USERS[userKey].email, organizationId: SEED_ORGS[target.org].id };
}

/** Creates an account through the sign-up page with a runtime-built password; lands on `/onboarding`. */
export async function signUp(page: Page, email: string) {
  const password = randomBytes(12).toString("hex");
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("E2E Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/onboarding/);
  return { email, password };
}

/** The signed-in session as the server sees it (user email and active organization). */
export async function currentSession(page: Page) {
  const res = await page.request.get("/api/auth/get-session");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as {
    user: { email: string };
    session: { activeOrganizationId: string | null };
  } | null;
  return body;
}
