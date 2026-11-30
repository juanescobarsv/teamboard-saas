// Zero-config demo: `pnpm demo` (or `node scripts/demo.mjs`). Needs Docker and Node only:
// no API keys and no .env file. Starts Postgres, migrates, seeds, builds and serves the app on a
// production build with replay AI, fake billing and one-click demo sign-in (synthetic data only).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dbPort = process.env.PG_PORT ?? "5432";
const port = process.env.DEMO_PORT ?? "3000";
const dbBase = `localhost:${dbPort}/teamboard`;
// Secrets are generated per run and never written to disk.
const secret = (bytes) => randomBytes(bytes).toString("hex");
const env = {
  ...process.env,
  PG_PORT: dbPort,
  DATABASE_URL: `postgres://teamboard:teamboard@${dbBase}`,
  DATABASE_URL_APP: `postgres://teamboard_app:${secret(12)}@${dbBase}`,
  BETTER_AUTH_SECRET: secret(24),
  BETTER_AUTH_URL: `http://localhost:${port}`,
  BILLING_FAKE_WEBHOOK_SECRET: secret(24),
  BILLING_PROVIDER: "fake",
  AI_PROVIDER: "replay",
  DEMO_MODE: "true",
  // Pinned so the seeded dates and the replayed weekly summary window line up on any day.
  SEED_REFERENCE_DATE: "2026-11-29",
  // One-click demo sign-in repeats often on a throwaway database; the default of 5 would lock it out.
  AUTH_RATE_LIMIT_SIGN_IN_MAX: "1000",
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
  STRIPE_PRICE_PRO: "",
};

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12))
  fail(`Node 22.12+ is required (found ${process.versions.node}).`);

const hasPnpm = spawnSync("pnpm", ["--version"], { stdio: "ignore" }).status === 0;
const pnpm = hasPnpm ? ["pnpm"] : ["corepack", "pnpm"];
const cmdOf = (args) => [pnpm[0], [...pnpm.slice(1), ...args]];

function fail(msg) {
  console.error(`demo: ${msg}`);
  process.exit(1);
}
function run(label, cmd, args) {
  console.log(`\n==> ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) fail(`step failed: ${label}`);
}

if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0)
  fail("Docker is not running (start Docker Desktop or the Docker daemon).");

run("Install dependencies", ...cmdOf(["install", "--frozen-lockfile"]));
run("Start Postgres (Docker Compose)", "docker", ["compose", "up", "-d", "--wait", "db"]);
run("Build shared package", ...cmdOf(["--filter", "@teamboard/shared", "build"]));
run("Migrate", ...cmdOf(["db:migrate"]));
run("Create the non-owner app role (RLS applies)", ...cmdOf(["db:setup-roles"]));
run("Seed synthetic data", ...cmdOf(["db:seed"]));
run("Production build", ...cmdOf(["--filter", "@teamboard/web", "build"]));

console.log(
  `\n==> Serving http://localhost:${port} (replay AI, fake billing, synthetic data). Ctrl+C to stop.`,
);
console.log(
  "    Use the one-click demo buttons on the sign-in page. Stop the database later with: docker compose down",
);
const server = spawn(
  pnpm[0],
  [...pnpm.slice(1), "--filter", "@teamboard/web", "start", "--port", port],
  {
    cwd: root,
    env,
    stdio: "inherit",
  },
);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 0));
