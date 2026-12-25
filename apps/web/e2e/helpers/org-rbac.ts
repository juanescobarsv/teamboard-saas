import { expect, type Page } from "@playwright/test";

/** Creates the first organization from `/onboarding`; resolves on `/boards`. */
export async function createOrganization(page: Page, name: string) {
  await page.getByLabel("Organization name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.waitForURL(/\/boards/);
}

/** Creates a board from the boards list, opens it and returns its URL path. */
export async function createAndOpenBoard(page: Page, name: string) {
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board name").fill(name);
  await page.getByRole("button", { name: "Create board" }).click();
  await page
    .getByRole("link", { name: new RegExp(name) })
    .first()
    .click();
  await page.waitForURL(/\/boards\/.+/);
  await expect(page.getByTestId("connection-status")).toHaveText("Live");
  return new URL(page.url()).pathname;
}

/** Invites `email` on `/members` and returns the link the "Copy link" button puts on the clipboard. */
export async function inviteAndCopyLink(
  page: Page,
  email: string,
  role: "member" | "viewer" | "admin" = "member",
) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/members");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Role", { exact: true }).selectOption(role);
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByTestId("invite-done")).toContainText(email);
  const row = page.getByTestId("invitation-row").filter({ hasText: email });
  await expect(row).toBeVisible();
  const copy = row.getByRole("button", { name: `Copy invite link for ${email}` });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Changes a member's role on `/members` and waits until the server-rendered row shows it. */
export async function changeRole(
  page: Page,
  memberName: string,
  role: "admin" | "member" | "viewer",
) {
  await page.goto("/members");
  await page.getByLabel(`Role of ${memberName}`).selectOption(role);
  await expect(page.getByLabel(`Role of ${memberName}`)).toHaveValue(role);
}
