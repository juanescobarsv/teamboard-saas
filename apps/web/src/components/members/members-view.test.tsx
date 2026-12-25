import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { can } from "@teamboard/shared/permissions";
import { ROLES } from "@teamboard/shared/roles";

const actions = vi.hoisted(() => ({
  inviteMember: vi.fn(),
  revokeInvitationAction: vi.fn(),
  removeMemberAction: vi.fn(),
  leaveOrganization: vi.fn(),
  changeMemberRole: vi.fn(),
  acceptInvitationAction: vi.fn(),
  deleteOrg: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/_actions/members", () => actions);
vi.mock("@/app/_actions/org", () => ({ deleteOrg: actions.deleteOrg }));

import { MembersView, type MembersViewProps } from "./members-view";

const members = [
  {
    userId: "u-owner",
    name: "Olive Owner",
    email: "olive@example.com",
    role: "owner",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    userId: "u-me",
    name: "Me Myself",
    email: "me@example.com",
    role: "member",
    joinedAt: "2026-01-02T00:00:00.000Z",
  },
  {
    userId: "u-other",
    name: "Other Person",
    email: "other@example.com",
    role: "viewer",
    joinedAt: "2026-01-03T00:00:00.000Z",
  },
] as MembersViewProps["members"];
const invitations = [
  {
    id: "inv-1",
    email: "new@example.com",
    role: "member",
    expiresAt: "2026-01-05T10:00:00.000Z",
    createdAt: "2026-01-03T10:00:00.000Z",
  },
] as MembersViewProps["invitations"];

const props = (over: Partial<MembersViewProps> = {}): MembersViewProps => ({
  role: "owner",
  currentUserId: "u-me",
  orgName: "Acme Robotics",
  members,
  invitations,
  seats: { used: 3, limit: 25, plan: "pro" },
  ...over,
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("MembersView by role", () => {
  it("shows no membership or deletion control on a locked demo organization, for all 4 roles", () => {
    for (const role of ROLES) {
      render(<MembersView {...props({ role, demoLocked: true })} />);
      expect(screen.getByTestId("demo-locked")).toBeInTheDocument();
      expect(screen.getByText("Other Person")).toBeInTheDocument();
      expect(screen.queryByLabelText("Role of Other Person")).toBeNull();
      for (const name of [
        "Remove Other Person",
        "Send invite",
        "Leave organization",
        "Delete organization",
      ]) {
        expect(screen.queryByRole("button", { name }), `${role} ${name}`).toBeNull();
      }
      cleanup();
    }
  });

  it("shows controls exactly where the matrix allows, for all 4 roles", () => {
    for (const role of ROLES) {
      render(<MembersView {...props({ role, currentUserId: "u-me" })} />);
      const canUpdate = can(role, "member", "update");
      const canRemove = can(role, "member", "delete");
      expect(Boolean(screen.queryByLabelText("Role of Other Person")), `${role} select`).toBe(
        canUpdate,
      );
      expect(
        Boolean(screen.queryByRole("button", { name: "Remove Other Person" })),
        `${role} remove`,
      ).toBe(canRemove);
      expect(Boolean(screen.queryByRole("button", { name: "Send invite" })), `${role} invite`).toBe(
        can(role, "invitation", "create"),
      );
      expect(Boolean(screen.queryByText(/^Invitations \(/)), `${role} invitations`).toBe(
        can(role, "invitation", "read"),
      );
      expect(
        Boolean(screen.queryByRole("button", { name: "Delete organization" })),
        `${role} delete`,
      ).toBe(can(role, "organization", "delete"));
      expect(screen.getByRole("button", { name: "Leave organization" })).toBeInTheDocument();
      cleanup();
    }
  });

  it("never offers owner rows or the owner role to a non-owner", () => {
    render(<MembersView {...props({ role: "admin" })} />);
    expect(screen.queryByLabelText("Role of Olive Owner")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Olive Owner" })).toBeNull();
    const select = screen.getByLabelText("Role of Other Person") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).not.toContain("owner");
  });

  it("has no controls on the signed-in user's own row", () => {
    render(<MembersView {...props({ role: "owner" })} />);
    expect(screen.queryByLabelText("Role of Me Myself")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Me Myself" })).toBeNull();
  });

  it("calls the role and remove actions", async () => {
    actions.changeMemberRole.mockResolvedValue({ ok: true });
    actions.removeMemberAction.mockResolvedValue({ ok: true });
    render(<MembersView {...props({ role: "owner" })} />);
    fireEvent.change(screen.getByLabelText("Role of Other Person"), { target: { value: "admin" } });
    await waitFor(() =>
      expect(actions.changeMemberRole).toHaveBeenCalledWith({ userId: "u-other", role: "admin" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Other Person" }));
    await waitFor(() =>
      expect(actions.removeMemberAction).toHaveBeenCalledWith({ userId: "u-other" }),
    );
  });
});

describe("invitations panel", () => {
  it("shows email, role, expiry, the not-sent note, copy and revoke", async () => {
    actions.revokeInvitationAction.mockResolvedValue({ ok: true });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<MembersView {...props()} />);
    const row = screen.getByTestId("invitation-row");
    expect(row).toHaveTextContent("new@example.com");
    expect(row).toHaveTextContent("Member");
    expect(row).toHaveTextContent("2026-01-05 10:00 UTC");
    expect(row).toHaveTextContent("Not sent, copy link");
    fireEvent.click(screen.getByRole("button", { name: /Copy invite link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]![0]).toContain("/accept-invite/inv-1?email=new%40example.com");
    fireEvent.click(screen.getByRole("button", { name: /Revoke invitation/ }));
    await waitFor(() =>
      expect(actions.revokeInvitationAction).toHaveBeenCalledWith({ invitationId: "inv-1" }),
    );
  });
});

describe("invite form", () => {
  it("shows the seat meter", () => {
    render(<MembersView {...props({ seats: { used: 2, limit: 3, plan: "free" } })} />);
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(screen.queryByTestId("seat-limit-prompt")).toBeNull();
  });

  it("at the seat limit disables the form and links to /billing", () => {
    render(<MembersView {...props({ seats: { used: 3, limit: 3, plan: "free" } })} />);
    expect(screen.getByRole("button", { name: "Send invite" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Upgrade your plan" })).toHaveAttribute(
      "href",
      "/billing",
    );
  });

  it("shows the upgrade prompt when the server answers limit_reached", async () => {
    actions.inviteMember.mockResolvedValue({ ok: false, error: { code: "limit_reached" } });
    render(<MembersView {...props()} />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "x@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(await screen.findByTestId("seat-limit-prompt")).toBeInTheDocument();
  });

  it("only an owner can pick the owner role", () => {
    render(<MembersView {...props({ role: "admin" })} />);
    const role = screen.getByLabelText("Role", { selector: "select" }) as HTMLSelectElement;
    expect([...role.options].map((o) => o.value)).not.toContain("owner");
  });
});

describe("danger zone", () => {
  it("requires the typed organization name before deleting", async () => {
    actions.deleteOrg.mockResolvedValue({ ok: true });
    render(<MembersView {...props({ role: "owner" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
    const confirm = screen.getAllByRole("button", { name: "Delete organization" }).at(-1)!;
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: "Acme" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Organization name"), {
      target: { value: "Acme Robotics" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(actions.deleteOrg).toHaveBeenCalledOnce());
  });

  it("says to cancel the subscription when it blocks the deletion", async () => {
    actions.deleteOrg.mockResolvedValue({ ok: false, error: { code: "conflict" } });
    render(<MembersView {...props({ role: "owner" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
    fireEvent.change(screen.getByLabelText("Organization name"), {
      target: { value: "Acme Robotics" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Delete organization" }).at(-1)!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cancel it on the billing page");
  });

  it("explains the last-owner conflict on leave", async () => {
    actions.leaveOrganization.mockResolvedValue({ ok: false, error: { code: "conflict" } });
    render(<MembersView {...props({ role: "owner" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("last owner");
  });
});
