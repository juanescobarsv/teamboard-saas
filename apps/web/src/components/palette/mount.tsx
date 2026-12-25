"use client";

import { useRouter } from "next/navigation";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { Role } from "@teamboard/shared/roles";
import { Button, Icon, Kbd } from "@/components/ui";
import { authClient } from "@/lib/auth-client";
import { registerCommand, useCommands } from "@/lib/commands";
import { useShortcut } from "@/lib/shortcuts";
import { applyTheme, oppositeTheme, readTheme } from "@/lib/theme";
import { ShortcutHelp } from "./shortcut-help";

// cmdk lives behind a dynamic import: the chunk loads on first open, never with the board bundle.
const PaletteView = lazy(() => import("./palette-view"));

/** "Commands" button (rendered in the page header), Cmd/Ctrl+K palette and `?` shortcut help. Lists the bus commands the role may run. */
export function PaletteMount({ role }: { role: Role }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const commands = useCommands(role);
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });

  useShortcut(
    "mod+k",
    () => {
      setHelp(false);
      setOpen((o) => !o);
    },
    {
      description: "Open the command palette",
      allowInInputs: true,
      allowInDialogs: true,
    },
  );
  useShortcut("?", () => setHelp(true), { description: "Show keyboard shortcuts" });

  useEffect(() => {
    const offs = [
      registerCommand({
        id: "app.theme",
        title: "Toggle theme",
        permission: null,
        run: () => applyTheme(oppositeTheme(readTheme())),
      }),
      registerCommand({
        id: "app.signOut",
        title: "Sign out",
        permission: null,
        run: async () => {
          try {
            await authClient.signOut();
          } finally {
            routerRef.current.push("/sign-in");
            routerRef.current.refresh();
          }
        },
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Button
        variant="ghost"
        className="ml-auto"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="search" size={12} />
        Commands
        <span className="hidden md:inline">
          <Kbd>Ctrl K</Kbd>
        </span>
      </Button>
      {open && (
        <Suspense fallback={null}>
          <PaletteView commands={commands} onClose={close} />
        </Suspense>
      )}
      <ShortcutHelp open={help} onOpenChange={setHelp} />
    </>
  );
}
