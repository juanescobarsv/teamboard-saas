import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runMigrations, setupRoles } from "../src/db/migrate";
import { assertSeedHostAllowed, remoteAllowed } from "../src/db/seed/guard";
import { fillEnv } from "../src/db/seed/setup-env";
import { findRepoRoot, loadRootEnv } from "../src/lib/root-env";

/** `pnpm setup`: fill blank local secrets, build shared, migrate, set roles, seed. */
async function main() {
  const root = findRepoRoot(process.cwd());
  if (root === null)
    throw new Error("Run from inside the repository (pnpm-workspace.yaml not found)");

  const envPath = join(root, ".env");
  if (!existsSync(envPath)) {
    copyFileSync(join(root, ".env.example"), envPath);
    console.log("created .env from .env.example");
  }
  const { content, filled } = fillEnv(readFileSync(envPath, "utf8"));
  if (filled.length > 0) writeFileSync(envPath, content);
  console.log(
    filled.length > 0 ? `filled blank values: ${filled.join(", ")}` : "no blank values to fill",
  );

  loadRootEnv();
  const owner = process.env.DATABASE_URL;
  const app = process.env.DATABASE_URL_APP;
  if (!owner || !app) throw new Error("DATABASE_URL and DATABASE_URL_APP are required");
  // Refuse before touching anything: migrate and role setup are as destructive as the seed.
  assertSeedHostAllowed(owner, remoteAllowed(process.env.SEED_ALLOW_REMOTE));

  console.log("building packages/shared");
  execFileSync("pnpm", ["--filter", "@teamboard/shared", "build"], { cwd: root, stdio: "inherit" });

  await runMigrations(owner);
  console.log("migrations applied");
  await setupRoles(owner, app);
  console.log("teamboard_app can log in");
  // Imported only now: the seed reads @teamboard/shared, which exists only after the build above.
  const { runSeed } = await import("./db-seed");
  const out = await runSeed(owner);
  console.log("seeded:", JSON.stringify(out.summary));
  console.log(`digest ${out.digest}\nsetup done: run pnpm dev`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
