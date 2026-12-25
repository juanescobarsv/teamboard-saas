"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import type { Role } from "@teamboard/shared/roles";
import { PaletteMount } from "@/components/palette/mount";
import { cn } from "@/components/ui";
import { titleFor, visibleNav } from "./nav";
import { ThemeToggle } from "./theme-toggle";

export type ShellProps = {
  role: Role;
  /** Organization name and plan badge (streamed; the shell paints without waiting for it). */
  orgSlot: ReactNode;
  /** Streamed dynamic palette commands (renders nothing). */
  paletteSlot?: ReactNode;
  children: ReactNode;
};

/** 208px sidebar from md up; a top bar with a scrolling nav row below 768px. */
export function Shell({ role, orgSlot, paletteSlot, children }: ShellProps) {
  const pathname = usePathname() ?? "/";
  const items = visibleNav(role);
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside className="shrink-0 border-b border-border bg-surface md:w-[208px] md:border-r md:border-b-0">
        <div className="flex flex-col md:sticky md:top-0 md:h-[calc(100dvh-27px)]">
          <div className="flex items-center justify-between gap-2 px-3 py-2 md:border-b md:border-border md:py-3">
            <div className="min-w-0 flex-1" data-testid="org-slot">
              {orgSlot}
            </div>
            <span className="md:hidden">
              <ThemeToggle />
            </span>
          </div>
          <nav
            aria-label="Main"
            className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:overflow-visible md:p-2"
          >
            {items.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-11 items-center rounded-control px-2.5 text-[13px] transition-colors duration-[120ms] ease-linear md:min-h-[30px]",
                    active
                      ? "bg-raised text-text shadow-[inset_2px_0_0_var(--accent)]"
                      : "text-text-2 hover:bg-raised hover:text-text",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="mt-auto hidden border-t border-border p-2 md:block">
            <ThemeToggle />
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-11 items-center border-b border-border px-4">
          {/* Static: paints with the shell, so LCP never waits on data. Pages below use h2. */}
          <h1 className="text-[15px] font-semibold text-text">{titleFor(pathname)}</h1>
          <PaletteMount role={role} />
        </header>
        <main id="main" className="min-w-0 flex-1 p-4">
          {children}
        </main>
      </div>
      {paletteSlot}
    </div>
  );
}
