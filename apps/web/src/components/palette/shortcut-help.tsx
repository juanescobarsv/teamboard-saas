"use client";

import { Dialog, Kbd } from "@/components/ui";
import { listShortcuts } from "@/lib/shortcuts";

const label = (keys: string) => keys.replace(/\bmod\b/g, "Ctrl/Cmd");

/** Lists the registered shortcuts that carry a description. Esc closes; focus returns to the opener. */
export function ShortcutHelp({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  if (!open) return null;
  const items = listShortcuts();
  return (
    <Dialog open onOpenChange={onOpenChange} title="Keyboard shortcuts">
      <ul aria-label="Shortcuts" className="flex flex-col gap-1">
        {items.map((s) => (
          <li
            key={`${s.keys}:${s.description}`}
            className="flex items-center justify-between gap-3 text-[13px]"
          >
            <span className="text-text-2">{s.description}</span>
            <Kbd aria-label={`Keys: ${label(s.keys)}`}>{label(s.keys)}</Kbd>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
