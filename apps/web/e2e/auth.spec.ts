import { randomBytes } from "node:crypto";
import { SEED_ORGS, SEED_USERS } from "../src/lib/seed-manifest";
import { currentSession, demoSignIn, expect, signUp, test } from "./fixtures";

test("sign-up, then create an organization, lands on /boards", async ({ sessions }) => {
  const [page] = await sessions(1);
  const email = `e2e-${randomBytes(4).toString("hex")}@example.com`;
  await signUp(page!, email);
  await expect(page!.getByTestId("synthetic-notice")).toBeVisible();

  await page!.getByLabel("Organization name").fill("E2E Org");
  await page!.getByRole("button", { name: "Create organization" }).click();
  await page!.waitForURL(/\/boards/);

  const session = await currentSession(page!);
  expect(session?.user.email).toBe(email);
  expect(session?.session.activeOrganizationId).toBeTruthy();
});

test("wrong credentials show the designed error, not raw text", async ({ sessions }) => {
  const [page] = await sessions(1);
  await page!.goto("/sign-in");
  await page!.getByLabel("Email").fill(SEED_USERS.avery.email);
  await page!.getByLabel("Password").fill(randomBytes(8).toString("hex"));
  await page!.getByRole("button", { name: "Sign in" }).click();
  await expect(page!.getByTestId("form-error")).toContainText("incorrect");
  await expect(page!).toHaveURL(/\/sign-in/);
});

test("demo sign-in works in two contexts as different users at once", async ({ sessions }) => {
  const [a, b] = await sessions(2);
  const [first, second] = await Promise.all([
    demoSignIn(a!, "avery", "acme"),
    demoSignIn(b!, "gina", "globex"),
  ]);
  expect(first.organizationId).toBe(SEED_ORGS.acme.id);
  expect(second.organizationId).toBe(SEED_ORGS.globex.id);

  const [sa, sb] = await Promise.all([currentSession(a!), currentSession(b!)]);
  expect(sa?.user.email).toBe(SEED_USERS.avery.email);
  expect(sa?.session.activeOrganizationId).toBe(SEED_ORGS.acme.id);
  expect(sb?.user.email).toBe(SEED_USERS.gina.email);
  expect(sb?.session.activeOrganizationId).toBe(SEED_ORGS.globex.id);
});
