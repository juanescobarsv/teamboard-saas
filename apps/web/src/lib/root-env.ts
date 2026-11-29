import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "dotenv";

/** Env files read from the repo root, highest precedence first (dotenv never overrides). */
export const ROOT_ENV_FILES = [".env.local", ".env"] as const;

/** Walks up from `start` to the directory holding `pnpm-workspace.yaml`; null when there is none. */
export function findRepoRoot(start: string): string | null {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Loads the repo-root `.env.local` and `.env` into `process.env` (README quick start: one `.env`
 * at the root). Next only reads env files from `apps/web`, and drizzle-kit and the seed script run
 * with `apps/web` as their working directory, so all three call this. Variables already set in the
 * environment (Vercel, CI, the shell) always win. Returns the files that existed, never their values.
 */
export function loadRootEnv(start: string = process.cwd()): string[] {
  const root = findRepoRoot(start);
  if (root === null) return [];
  const files = ROOT_ENV_FILES.map((f) => join(root, f)).filter((f) => existsSync(f));
  if (files.length > 0) config({ path: files, quiet: true });
  return files;
}
