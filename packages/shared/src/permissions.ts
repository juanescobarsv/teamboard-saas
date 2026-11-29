import type { Role } from "./roles.js";

/**
 * The one permission matrix (resource x action -> roles). Checks live here and nowhere else.
 * `member`, `invitation` and `organization` use the action names of Better Auth's organization
 * plugin so the plugin's own role checks can be built from this table (see `server/auth`).
 */
export const PERMISSIONS = {
  organization: {
    read: ["owner", "admin", "member", "viewer"],
    update: ["owner", "admin"],
    delete: ["owner"],
  },
  member: {
    read: ["owner", "admin", "member", "viewer"],
    create: ["owner", "admin"],
    update: ["owner", "admin"],
    delete: ["owner", "admin"],
  },
  invitation: {
    read: ["owner", "admin"],
    create: ["owner", "admin"],
    cancel: ["owner", "admin"],
  },
  board: {
    read: ["owner", "admin", "member", "viewer"],
    create: ["owner", "admin", "member"],
    update: ["owner", "admin", "member"],
    delete: ["owner", "admin"],
  },
  task: {
    read: ["owner", "admin", "member", "viewer"],
    create: ["owner", "admin", "member"],
    update: ["owner", "admin", "member"],
    move: ["owner", "admin", "member"],
    delete: ["owner", "admin", "member"],
  },
  audit: {
    read: ["owner", "admin"],
  },
  billing: {
    read: ["owner", "admin"],
    manage: ["owner"],
  },
  ai: {
    use: ["owner", "admin", "member"],
  },
} as const satisfies Record<string, Record<string, readonly Role[]>>;

type Matrix = typeof PERMISSIONS;
export type Resource = keyof Matrix;
export type Action<R extends Resource = Resource> = R extends Resource
  ? keyof Matrix[R] & string
  : never;
/** A `[resource, action]` pair as used by endpoint access declarations. */
export type Permission = { [R in Resource]: readonly [R, Action<R>] }[Resource];

export const RESOURCES = Object.keys(PERMISSIONS) as Resource[];

export function actionsOf<R extends Resource>(resource: R): Action<R>[] {
  return Object.keys(PERMISSIONS[resource]) as Action<R>[];
}

/** True when `role` may perform `action` on `resource`. Unknown cells deny. */
export function can<R extends Resource>(role: Role, resource: R, action: Action<R>): boolean {
  if (!Object.hasOwn(PERMISSIONS, resource)) return false;
  const cells = PERMISSIONS[resource] as Record<string, readonly Role[]>;
  if (!Object.hasOwn(cells, action)) return false;
  return (cells[action] ?? []).includes(role);
}
