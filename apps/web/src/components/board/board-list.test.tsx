import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/_actions/boards", () => ({ createBoard: vi.fn() }));

import { BoardList } from "./board-list";

afterEach(cleanup);

const boards = [
  { id: "b1", name: "Q4 Launch", taskCount: 40 },
  { id: "b2", name: "Platform", taskCount: 1 },
];

describe("BoardList", () => {
  it("lists boards with task counts", () => {
    render(<BoardList boards={boards} usage={{ used: 2, limit: 20, plan: "pro" }} role="owner" />);
    expect(screen.getByText("Q4 Launch")).toBeTruthy();
    expect(screen.getByText("40 tasks")).toBeTruthy();
    expect(screen.getByText("1 task")).toBeTruthy();
  });

  it("shows the New board button exactly to roles with board:create", () => {
    for (const role of ROLES) {
      render(<BoardList boards={boards} usage={{ used: 1, limit: 20, plan: "pro" }} role={role} />);
      const button = screen.queryByRole("button", { name: "New board" });
      expect(Boolean(button), role).toBe(can(role, "board", "create"));
      cleanup();
    }
  });

  it("at the limit disables the button and shows the meter and an upgrade link to /billing", () => {
    render(<BoardList boards={boards} usage={{ used: 2, limit: 2, plan: "free" }} role="admin" />);
    expect((screen.getByRole("button", { name: "New board" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("2 / 2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Upgrade your plan" }).getAttribute("href")).toBe(
      "/billing",
    );
  });

  it("shows an empty state when there are no boards", () => {
    render(<BoardList boards={[]} usage={{ used: 0, limit: 2, plan: "free" }} role="member" />);
    expect(screen.getByText("No boards yet")).toBeTruthy();
  });
});
