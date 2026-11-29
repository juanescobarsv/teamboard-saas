import { runMigrations } from "../src/db/migrate";
import { loadRootEnv } from "../src/lib/root-env";

async function main() {
  loadRootEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (owner role) is required for db:migrate");
  await runMigrations(url);
  console.log("migrations applied");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
