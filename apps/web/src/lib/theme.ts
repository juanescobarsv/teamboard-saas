/** Theme helpers. The cookie is the source of truth; unset means "follow the system" (tokens.css handles that with no data-theme). */
export const THEME_COOKIE = "tb-theme";
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Narrows an untrusted cookie value; anything else is "unset". */
export function parseTheme(value: string | null | undefined): Theme | undefined {
  return (THEMES as readonly string[]).includes(value ?? "") ? (value as Theme) : undefined;
}

export const oppositeTheme = (t: Theme): Theme => (t === "dark" ? "light" : "dark");

/** The theme in effect: the explicit choice, else the system preference. */
export function effectiveTheme(explicit: Theme | undefined, systemPrefersLight: boolean): Theme {
  return explicit ?? (systemPrefersLight ? "light" : "dark");
}

/** String for `document.cookie` (one year, lax). */
export function themeCookieString(theme: Theme): string {
  return `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** Client only: applies the theme to `<html>` and persists it. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  doc.documentElement.dataset.theme = theme;
  doc.cookie = themeCookieString(theme);
}

/** Client only: current effective theme read from the DOM. */
export function readTheme(doc: Document = document, win: Window = window): Theme {
  const explicit = parseTheme(doc.documentElement.dataset.theme);
  return effectiveTheme(
    explicit,
    win.matchMedia?.("(prefers-color-scheme: light)").matches ?? false,
  );
}
