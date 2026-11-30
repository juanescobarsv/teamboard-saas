/**
 * Runs the Stripe Test Mode suite (`pnpm test:stripe-live`, docs/billing.md). Reads
 * STRIPE_SECRET_KEY (or STRIPE_SECRET_KEY_TEST) from the environment and never prints a secret.
 * 1. Refuses anything but a test-mode key.
 * 2. Finds or creates the Pro price by lookup key when STRIPE_PRICE_PRO is not set.
 * 3. Takes the webhook secret `stripe listen` signs with (it may differ from the dashboard's).
 * 4. Runs only the live suite against a local test database.
 */
import { spawn, spawnSync } from "node:child_process";
import Stripe from "stripe";

const LOOKUP_KEY = "teamboard_pro_monthly_test";

const key = process.env.STRIPE_SECRET_KEY ?? process.env.STRIPE_SECRET_KEY_TEST ?? "";
if (!/^(sk|rk)_test_/.test(key)) {
  console.error(
    "A Stripe test-mode key is required (STRIPE_SECRET_KEY_TEST); live keys are refused.",
  );
  process.exit(2);
}
if (!process.env.DATABASE_URL_TEST) {
  console.error("DATABASE_URL_TEST (a local Postgres) is required for the pipeline assertions.");
  process.exit(2);
}

const stripe = new Stripe(key);

async function ensurePrice(): Promise<string> {
  const found = await stripe.prices.list({ lookup_keys: [LOOKUP_KEY], active: true, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const product = await stripe.products.create({ name: "TeamBoard Pro (test)" });
  const price = await stripe.prices.create({
    product: product.id,
    currency: "usd",
    unit_amount: 1200,
    recurring: { interval: "month" },
    lookup_key: LOOKUP_KEY,
    transfer_lookup_key: true,
  });
  return price.id;
}

const printed = spawnSync("stripe", ["listen", "--print-secret"], {
  env: { ...process.env, STRIPE_API_KEY: key },
  encoding: "utf8",
});
const cliSecret = printed.stdout.trim();
const webhookSecret = cliSecret.startsWith("whsec_")
  ? cliSecret
  : (process.env.STRIPE_WEBHOOK_SECRET ?? process.env.STRIPE_WEBHOOK_SECRET_TEST ?? "");
if (!webhookSecret.startsWith("whsec_")) {
  console.error("No webhook signing secret: is the Stripe CLI installed and logged in?");
  process.exit(2);
}

void ensurePriceOrEnv().then(run);

async function ensurePriceOrEnv(): Promise<string> {
  return process.env.STRIPE_PRICE_PRO || (await ensurePrice());
}

function run(price: string) {
  const child = spawn(
    "pnpm",
    ["exec", "vitest", "run", "--project", "node", "--coverage.enabled=false", "stripe-live"],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        STRIPE_LIVE: "1",
        STRIPE_SECRET_KEY: key,
        STRIPE_WEBHOOK_SECRET: webhookSecret,
        STRIPE_PRICE_PRO: price,
      },
    },
  );
  child.on("exit", (code) => process.exit(code ?? 1));
}
