"use client";

import { Button } from "@/components/ui";
import { applyTheme, oppositeTheme, readTheme } from "@/lib/theme";

/** Flips light/dark and persists the choice in a cookie (the server reads it on the next request). */
export function ThemeToggle() {
  return (
    <Button
      variant="ghost"
      aria-label="Toggle theme"
      onClick={() => applyTheme(oppositeTheme(readTheme()))}
    >
      Theme
    </Button>
  );
}
