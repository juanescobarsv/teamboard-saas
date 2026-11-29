import { useMemo, useSyncExternalStore } from "react";
import { can, type Permission } from "@teamboard/shared/permissions";
import type { Role } from "@teamboard/shared/roles";

/** A palette command. `permission: null` means any signed-in role. The palette (T34) renders `commandsFor(role)`. */
export type Command = {
  id: string;
  title: string;
  permission: Permission | null;
  run: () => void | Promise<void>;
};

const registry = new Map<string, Command>();
const listeners = new Set<() => void>();
let snapshot: readonly Command[] = [];

function publish() {
  snapshot = Object.freeze([...registry.values()]);
  for (const l of listeners) l();
}

/** Registers (or replaces, by id) a command and returns its unregister function. */
export function registerCommand(command: Command): () => void {
  registry.set(command.id, command);
  publish();
  return () => {
    if (registry.get(command.id) === command) {
      registry.delete(command.id);
      publish();
    }
  };
}

/** Stable snapshot (same array until the registry changes). */
export const getCommands = (): readonly Command[] => snapshot;

export function subscribeCommands(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** `can()` for a `[resource, action]` pair (the union type cannot be spread into `can`). */
export const hasPermission = (role: Role, p: Permission): boolean => can(role, p[0], p[1] as never);

/** Commands the role may run, in registration order. UI hiding only; endpoints enforce on the server. */
export function filterCommands(commands: readonly Command[], role: Role): Command[] {
  return commands.filter((c) => c.permission === null || hasPermission(role, c.permission));
}

export const commandsFor = (role: Role): Command[] => filterCommands(snapshot, role);

/** React hook: live list of commands visible to `role`. */
export function useCommands(role: Role): Command[] {
  const all = useSyncExternalStore(subscribeCommands, getCommands, getCommands);
  return useMemo(() => filterCommands(all, role), [all, role]);
}
