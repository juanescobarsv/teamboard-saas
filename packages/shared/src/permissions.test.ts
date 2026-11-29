import { describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  HTTP_STATUS,
  AppError,
  Conflict,
  Forbidden,
  InvalidInput,
  LimitReached,
  NotFound,
  RateLimited,
  ReplayMiss,
  Stale,
  Unauthenticated,
  Unavailable,
  fail,
  ok,
} from "./errors.js";
import {
  actionsOf,
  can,
  PERMISSIONS,
  RESOURCES,
  type Action,
  type Resource,
} from "./permissions.js";
import { ROLES, type Role } from "./roles.js";

const ALL: Role[] = ["owner", "admin", "member", "viewer"];
const OA: Role[] = ["owner", "admin"];
const OAM: Role[] = ["owner", "admin", "member"];
const O: Role[] = ["owner"];

/** Written out by hand: the test fails if the matrix drifts from this table. */
const EXPECTED: Record<string, Role[]> = {
  "organization.read": ALL,
  "organization.update": OA,
  "organization.delete": O,
  "member.read": ALL,
  "member.create": OA,
  "member.update": OA,
  "member.delete": OA,
  "invitation.read": OA,
  "invitation.create": OA,
  "invitation.cancel": OA,
  "board.read": ALL,
  "board.create": OAM,
  "board.update": OAM,
  "board.delete": OA,
  "task.read": ALL,
  "task.create": OAM,
  "task.update": OAM,
  "task.move": OAM,
  "task.delete": OAM,
  "audit.read": OA,
  "billing.read": OA,
  "billing.manage": O,
  "ai.use": OAM,
};

describe("permission matrix", () => {
  it("covers exactly the expected cells", () => {
    const cells = RESOURCES.flatMap((r) => actionsOf(r).map((a) => `${r}.${a}`));
    expect(cells.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it("covers the eight resources of the PRD", () => {
    expect([...RESOURCES].sort()).toEqual(
      ["ai", "audit", "billing", "board", "invitation", "member", "organization", "task"].sort(),
    );
  });

  for (const [cell, allowed] of Object.entries(EXPECTED)) {
    for (const role of ROLES) {
      it(`${role} x ${cell} = ${allowed.includes(role)}`, () => {
        const [resource, action] = cell.split(".") as [Resource, Action];
        expect(can(role, resource, action as never)).toBe(allowed.includes(role));
      });
    }
  }

  it("denies unknown actions", () => {
    expect(can("owner", "board", "explode" as never)).toBe(false);
  });

  it("denies unknown resources and prototype keys without throwing", () => {
    expect(can("owner", "nothing" as never, "read" as never)).toBe(false);
    expect(can("owner", "constructor" as never, "read" as never)).toBe(false);
    expect(can("owner", "board", "constructor" as never)).toBe(false);
    expect(can("owner", "board", "toString" as never)).toBe(false);
  });

  it("has exactly the four roles, most privileged first", () => {
    expect([...ROLES]).toEqual(["owner", "admin", "member", "viewer"]);
    expect([...ROLES]).toEqual(ALL);
  });

  it("never grants a lower role something a higher role lacks", () => {
    for (const r of RESOURCES) {
      for (const a of actionsOf(r)) {
        const roles = (PERMISSIONS[r] as Record<string, readonly Role[]>)[a] ?? [];
        const lowest = Math.max(...roles.map((x) => ROLES.indexOf(x)));
        expect(roles.length).toBe(lowest + 1);
      }
    }
  });
});

describe("errors", () => {
  it("maps every code to a status per the architecture table", () => {
    expect(ERROR_CODES.map((c) => HTTP_STATUS[c])).toEqual([
      401, 404, 403, 400, 409, 409, 403, 429, 404, 503,
    ]);
  });
  it("builds results and typed errors", () => {
    expect(ok(1)).toEqual({ ok: true, data: 1 });
    expect(fail("stale", "x")).toEqual({ ok: false, error: { code: "stale", message: "x" } });
    expect(new NotFound()).toBeInstanceOf(AppError);
    expect(new NotFound().code).toBe("not_found");
  });
  it("every error class carries its code and message", () => {
    const classes = [
      Unauthenticated,
      NotFound,
      Forbidden,
      InvalidInput,
      Stale,
      Conflict,
      LimitReached,
      RateLimited,
      ReplayMiss,
      Unavailable,
    ];
    expect(classes.map((C) => new C("m").code)).toEqual([...ERROR_CODES]);
    expect(classes.map((C) => new C().message)).toEqual([...ERROR_CODES]);
    expect(new Stale("m").message).toBe("m");
  });
});
