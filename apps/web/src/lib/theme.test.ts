import { describe, expect, it } from "vitest";
import {
  THEME_COOKIE,
  effectiveTheme,
  oppositeTheme,
  parseTheme,
  themeCookieString,
} from "./theme";

describe("theme", () => {
  it("parses only known values", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    for (const bad of ["", "auto", "LIGHT", "x; y", null, undefined])
      expect(parseTheme(bad)).toBeUndefined();
  });
  it("falls back to the system preference when unset", () => {
    expect(effectiveTheme(undefined, true)).toBe("light");
    expect(effectiveTheme(undefined, false)).toBe("dark");
    expect(effectiveTheme("dark", true)).toBe("dark");
  });
  it("toggles and builds the cookie", () => {
    expect(oppositeTheme("dark")).toBe("light");
    expect(oppositeTheme("light")).toBe("dark");
    expect(themeCookieString("light")).toContain(`${THEME_COOKIE}=light`);
  });
});
