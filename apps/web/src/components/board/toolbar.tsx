"use client";

import { can } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";
import { Button, Icon, Kbd } from "@/components/ui";

/** "New task" for roles with `task:create`. Viewers get no button (the `c` shortcut explains why). */
export function Toolbar({ role, onNew }: { role: Role; onNew: () => void }) {
  if (!can(role, "task", "create")) return null;
  return (
    <Button variant="primary" onClick={onNew}>
      <Icon name="plus" size={12} />
      New task
      <Kbd>C</Kbd>
    </Button>
  );
}
