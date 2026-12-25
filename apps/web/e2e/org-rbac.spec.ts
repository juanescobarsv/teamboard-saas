import { randomBytes } from "node:crypto";
import { demoSignIn, expect, signUp, test } from "./fixtures";
import {
  changeRole,
  createAndOpenBoard,
  createOrganization,
  inviteAndCopyLink,
} from "./helpers/org-rbac";

/**
 * PRD flow 1: organization, invitation, roles and isolation across three browser contexts.
 * A owns a fresh organization (so nothing depends on seeded data), B is the invitee, and C is the
 * seeded Globex owner.
 */
test("invite, accept, demote to viewer, cross-tenant 404, audit trail", async ({ sessions }) => {
  const [a, b, c] = await sessions(3);
  const run = randomBytes(4).toString("hex");
  const emailA = `owner-${run}@example.com`;
  const emailB = `invitee-${run}@example.com`;
  const boardName = `RBAC board ${run}`;

  // A: sign up, create an organization and a board.
  await signUp(a!, emailA);
  await createOrganization(a!, `RBAC Org ${run}`);
  const boardPath = await createAndOpenBoard(a!, boardName);

  // A: invite B as a member and copy the link.
  const link = await inviteAndCopyLink(a!, emailB, "member");
  expect(new URL(link).pathname).toMatch(/^\/accept-invite\/.+/);
  expect(link).toContain(encodeURIComponent(emailB));

  // B: opens the link signed out, signs up with the invited address (prefilled), accepts, lands on the board.
  await b!.goto(link);
  await b!.waitForURL(/\/sign-up/);
  await expect(b!.getByLabel("Email")).toHaveValue(emailB);
  await b!.getByLabel("Name").fill("Invited Bea");
  await b!.getByLabel("Password").fill(randomBytes(12).toString("hex"));
  await b!.getByRole("button", { name: "Create account" }).click();
  await b!.waitForURL(/\/accept-invite\//);
  await expect(b!.getByText("You were invited as Member.")).toBeVisible();
  await b!.getByRole("button", { name: "Accept invitation" }).click();
  await b!.waitForURL(/\/boards$/);
  await b!
    .getByRole("link", { name: new RegExp(boardName) })
    .first()
    .click();
  await b!.waitForURL(`**${boardPath}`);
  await expect(b!.getByTestId("connection-status")).toHaveText("Live");
  // As a member B can create tasks and the new card has a drag handle (so the later absence is meaningful).
  const ownTitle = `Member task ${run}`;
  await b!.getByRole("button", { name: /New task/ }).click();
  await b!.getByLabel("Title").fill(ownTitle);
  await b!.getByRole("button", { name: "Create task" }).click();
  const ownCard = b!.getByTestId("task-card").filter({ hasText: ownTitle });
  await expect(ownCard).toBeVisible();
  await expect(ownCard).not.toHaveAttribute("aria-busy", "true");
  await expect(ownCard.getByTestId("drag-handle")).toBeVisible();

  // A: demotes B to viewer.
  await changeRole(a!, "Invited Bea", "viewer");

  // B kept the board open from before the demotion, so the create button is still on screen.
  const staleTitle = `Stale create ${run}`;
  await b!.getByRole("button", { name: /New task/ }).click();
  await b!.getByLabel("Title").fill(staleTitle);
  await b!.getByRole("button", { name: "Create task" }).click();
  // The server refuses: the optimistic card is undone and the user is told why.
  await expect(b!.getByText("You do not have permission to do that.")).toBeVisible();
  await expect(b!.getByTestId("task-card").filter({ hasText: staleTitle })).toHaveCount(0);

  // After navigation B still sees the card it made, but has no create button and no drag handles.
  await b!.goto(boardPath);
  await expect(b!.getByTestId("connection-status")).toHaveText("Live");
  await expect(b!.getByTestId("task-card").filter({ hasText: ownTitle })).toBeVisible();
  await expect(b!.getByRole("button", { name: /New task/ })).toHaveCount(0);
  await expect(b!.getByTestId("drag-handle")).toHaveCount(0);
  await expect(b!.getByTestId("task-card").filter({ hasText: staleTitle })).toHaveCount(0);

  // C: the seeded Globex owner opens A's board URL and gets the 404 page.
  await demoSignIn(c!, "gina", "globex");
  // The board route streams behind a loading boundary, so the HTTP status is already 200 when
  // `notFound()` fires; the contract is the rendered 404 page, with nothing of A's board in it.
  await c!.goto(boardPath);
  await expect(c!.getByText("This page could not be found.")).toBeVisible();
  await expect(c!.getByText(boardName)).toHaveCount(0);

  // A: the audit log shows the invitation, the acceptance and the role change.
  await a!.goto("/audit");
  const table = a!.getByRole("table");
  await expect(table.getByText("Invitation created")).toBeVisible();
  await expect(table.getByText("Invitation accepted")).toBeVisible();
  await expect(table.getByText("Member role changed")).toBeVisible();
});
