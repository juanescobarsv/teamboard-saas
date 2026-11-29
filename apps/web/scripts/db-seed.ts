import { createDb } from "../src/db/client";
import { assertSeedHostAllowed, remoteAllowed } from "../src/db/seed/guard";
import { seed, seedDigest } from "../src/db/seed";
import { loadRootEnv } from "../src/lib/root-env";

const DEFAULT_RNG_SEED = 20261129;

/** Seeds the owner-role database named by DATABASE_URL; shared with `pnpm setup`. */
export async function runSeed(url: string, env: NodeJS.ProcessEnv = process.env) {
  assertSeedHostAllowed(url, remoteAllowed(env.SEED_ALLOW_REMOTE));
  const ref = env.SEED_REFERENCE_DATE
    ? new Date(`${env.SEED_REFERENCE_DATE}T12:00:00Z`)
    : new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`);
  const { db, pool } = createDb(url, { max: 2 });
  try {
    const summary = await seed(db, { referenceDate: ref, rngSeed: DEFAULT_RNG_SEED });
    const digest = await seedDigest(db);
    return { summary, digest, referenceDate: ref.toISOString().slice(0, 10) };
  } finally {
    await pool.end();
  }
}

async function main() {
  loadRootEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (owner role) is required for db:seed");
  const out = await runSeed(url);
  console.log(`seeded (reference date ${out.referenceDate}):`, JSON.stringify(out.summary));
  console.log(`digest ${out.digest}`);
}

if (process.argv[1]?.endsWith("db-seed.ts")) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
