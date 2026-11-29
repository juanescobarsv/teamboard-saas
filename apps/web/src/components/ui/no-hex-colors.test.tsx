import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("design tokens only", () => {
  it("has no hex colours in components/**", () => {
    const offenders = walk(root)
      .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f))
      .flatMap((f) => (readFileSync(f, "utf8").match(HEX) ?? []).map((m) => `${f}: ${m}`));
    expect(offenders).toEqual([]);
  });

  it("the detector flags hex literals", () => {
    expect("fill: #fff; color:#8c96ff".match(HEX)).toHaveLength(2);
  });
});
