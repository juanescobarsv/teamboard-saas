import { createAccessControl } from "better-auth/plugins/access";
import { RESOURCES, actionsOf, can } from "@teamboard/shared/permissions";
import { ROLES, type Role } from "@teamboard/shared/roles";

type Statements = Record<string, string[]>;

/** Better Auth statements: every resource with every action of the shared matrix. */
export const statements: Statements = Object.fromEntries(
  RESOURCES.map((r) => [r, [...actionsOf(r)] as string[]]),
);

export const ac = createAccessControl(statements);

function statementsFor(role: Role): Statements {
  return Object.fromEntries(
    RESOURCES.map(
      (r) => [r, actionsOf(r).filter((a) => can(role, r, a as never)) as string[]] as const,
    ).filter(([, actions]) => actions.length > 0),
  );
}

/** The four roles, built from `PERMISSIONS` so the plugin's checks cannot drift from `can()`. */
export const roles = Object.fromEntries(
  ROLES.map((role) => [role, ac.newRole(statementsFor(role) as never)]),
) as unknown as Record<Role, ReturnType<typeof ac.newRole>>;
