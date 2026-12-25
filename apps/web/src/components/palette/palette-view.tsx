"use client";

import { Command } from "cmdk";
import { Dialog } from "@/components/ui";
import type { Command as BusCommand } from "@/lib/commands";

const ITEM =
  "flex min-h-11 cursor-pointer items-center rounded-control px-2.5 text-[13px] text-text-2 md:min-h-[30px] data-[selected=true]:bg-raised data-[selected=true]:text-text";

/** The cmdk list. Default export so `mount.tsx` can load it with a dynamic import. */
export default function PaletteView({
  commands,
  onClose,
}: {
  commands: readonly BusCommand[];
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Command palette">
      <Command label="Commands" loop>
        <Command.Input
          data-autofocus
          placeholder="Type a command"
          className="mb-2 min-h-11 w-full rounded-control border border-border-strong bg-surface px-2 text-[13px] text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent md:min-h-[30px]"
        />
        <Command.List aria-label="Commands" className="max-h-[320px] overflow-y-auto">
          <Command.Empty className="px-2.5 py-3 text-[12px] text-text-2">
            No matching commands
          </Command.Empty>
          {commands.map((c) => (
            <Command.Item
              key={c.id}
              value={`${c.title} ${c.id}`}
              className={ITEM}
              onSelect={() => {
                onClose();
                void c.run();
              }}
            >
              {c.title}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </Dialog>
  );
}
