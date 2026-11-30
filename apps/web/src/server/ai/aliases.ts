/**
 * Per-request aliases: the model sees `c1`/`m2`, never a database ID. The maps are the allowlist;
 * an alias outside them resolves to nothing (the model's guess is never substituted).
 */
export type AliasEntry = { id: string; name: string };

export type AliasMap = {
  /** alias -> entry, in presentation order. */
  readonly entries: ReadonlyMap<string, AliasEntry>;
  has(alias: string): boolean;
  resolve(alias: string | null | undefined): string | null;
};

export function buildAliasMap(prefix: "c" | "m", items: readonly AliasEntry[]): AliasMap {
  const entries = new Map<string, AliasEntry>();
  items.forEach((item, i) => entries.set(`${prefix}${i + 1}`, item));
  return {
    entries,
    has: (alias) => entries.has(alias),
    resolve: (alias) => (alias ? (entries.get(alias)?.id ?? null) : null),
  };
}

/** Display names go into the prompt as data: single line, bounded, no delimiter characters. */
export function safeName(name: string): string {
  return (
    name
      .replace(/[\r\n\t<>]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "(unnamed)"
  );
}
