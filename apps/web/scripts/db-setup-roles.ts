import { setupRoles } from "../src/db/migrate";
import { loadRootEnv } from "../src/lib/root-env";

async function main() {
  loadRootEnv();
  const owner = process.env.DATABASE_URL;
  const app = process.env.DATABASE_URL_APP;
  if (!owner || !app) {
    throw new Error("DATABASE_URL and DATABASE_URL_APP are required for db:setup-roles");
  }
  await setupRoles(owner, app);
  console.log("teamboard_app can log in");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
