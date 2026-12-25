import type { Permission } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { hasPermission } from "@/lib/commands";

export type NavItem = { href: string; label: string; permission: Permission };

/** Navigation entries. Visibility comes from the one permission matrix (Audit: owner and admin; Billing: owner). */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/boards", label: "Boards", permission: ["board", "read"] },
  { href: "/members", label: "Members", permission: ["member", "read"] },
  { href: "/audit", label: "Audit", permission: ["audit", "read"] },
  { href: "/billing", label: "Billing", permission: ["billing", "manage"] },
];

export const visibleNav = (role: Role): NavItem[] =>
  NAV_ITEMS.filter((i) => hasPermission(role, i.permission));

export function titleFor(pathname: string): string {
  return (
    NAV_ITEMS.find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`))?.label ??
    "TeamBoard"
  );
}
