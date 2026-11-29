const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Throws when `url` is not a local database, unless remote seeding was opted into (ADR-028). */
export function assertSeedHostAllowed(url: string, allowRemote: boolean): void {
  if (allowRemote) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("The database URL is not a valid URL");
  }
  // pg lets these query params override the URL host, so the hostname alone is bypassable.
  for (const param of ["host", "hostaddr"]) {
    if (parsed.searchParams.has(param)) {
      throw new Error(
        `Refusing to seed: the URL carries a "${param}" query parameter; set SEED_ALLOW_REMOTE=1 to seed a remote database`,
      );
    }
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to seed non-local host "${parsed.hostname}"; set SEED_ALLOW_REMOTE=1 to seed a remote database deliberately`,
    );
  }
}

/** `SEED_ALLOW_REMOTE` accepts 1 or true. */
export function remoteAllowed(value: string | undefined): boolean {
  return value === "1" || value === "true";
}
