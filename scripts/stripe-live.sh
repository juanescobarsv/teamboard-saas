#!/usr/bin/env bash
# Runs the Stripe Test Mode suite. Secrets come only from the factory's with-secret.sh (never
# printed, never written to disk); override its location with WITH_SECRET_SH. Needs the Stripe CLI
# (logged in) and DATABASE_URL_TEST pointing at a local Postgres. See docs/billing.md.
set -euo pipefail
cd "$(dirname "$0")/.."
with_secret="${WITH_SECRET_SH:-$HOME/Desktop/personal/portfolio/portfolio-factory/scripts/with-secret.sh}"
run=(pnpm --filter @teamboard/web exec tsx scripts/stripe-live.ts)
if [ -n "${STRIPE_SECRET_KEY_TEST:-}" ]; then exec "${run[@]}"; fi
exec "$with_secret" STRIPE_SECRET_KEY_TEST,STRIPE_WEBHOOK_SECRET_TEST -- "${run[@]}"
