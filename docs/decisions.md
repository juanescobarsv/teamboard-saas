# Decisions (ADR log)

## ADR-001 Monorepo: pnpm workspaces + Turborepo (2026-11-29)

PRD sets `repo_layout: monorepo`. `apps/web` (Next.js App Router: UI, server actions, route handlers incl. Stripe webhooks) + `packages/shared` (Zod contracts, plan limits, permission matrix). No `apps/api`: route handlers cover the API surface. A realtime service joins as `apps/*` only if the transport ADR needs one.

## ADR-002 TypeScript pinned to 5.9.3 (2026-11-29)

TypeScript 7.0.2 is npm `latest`, but typescript-eslint 8.x peers `<6.1.0` (registry/market/2026-11-29.md). Keep 5.9.3, the toolchain proven on the two shipped projects; moving to 6.0.3 is a follow-up (PRD A9).

## ADR-003 Versions: latest stable at scaffold time (2026-11-29)

Next 16.4.6, React 19.3.1, Tailwind 4.3.5, Zod 4.6.7, Drizzle ORM 0.45.4 / kit 0.31.11, Vitest 5.1.2, Playwright 1.65.1, Turbo 2.11.13, pnpm 12.23.0, @neondatabase/serverless 1.2.2. Planned for Stage B: better-auth 1.7.x, stripe 23.2.0 (API version 2026-11-18.endive), cmdk 1.1.1. ESLint stays on 9 (eslint-config-next default). Source: registry/market/2026-11-29.md.

## ADR-004 Node 22 LTS (2026-11-29)

`.nvmrc` = 22, same as the dev machine and the other projects. Node 24 is LTS too; bump together with the Vercel runtime.

## ADR-005 Auth: Better Auth + organizations plugin, not Clerk (2026-11-29)

Orgs, invitations and custom roles stored in our own Postgres, no external keys, and tenant data stays in one database where RLS can cover it. Clerk Organizations needs hosted keys plus webhook sync into the database. Invitations go to a Postgres outbox with a copy-link (no email provider; PRD A2).

## ADR-006 Billing behind `BillingProvider` with a local Stripe fake (2026-11-29)

No Stripe keys provided (factory missing-keys policy), and Deployment Protection blocks inbound Stripe webhooks to the deployment anyway. `BILLING_PROVIDER=fake` (default; signs webhook payloads with a test secret and replays recorded events) | `stripe` (test mode, local with the Stripe CLI). Contract tests pin the real payload shape. README labels it.

## ADR-007 Subscription-only AI: provider abstraction with replay default (2026-11-29)

No Anthropic API credits. `AI_PROVIDER` = `replay` (deployed) | `claude-cli` (local, evals) | `api` (optional) | `fake` (tests). Daily live-call guard is a Postgres counter (`DAILY_LLM_CALL_LIMIT`), no Upstash.

## ADR-008 Realtime transport deferred to the architect stage (2026-11-29)

Requirement fixed by the PRD (latency, convergence, per-board auth, catch-up from `board_events`); transport sits behind `RealtimeTransport`. Scan findings to weigh: Vercel Functions support WebSockets but need external pub/sub and are capped by max duration; Neon's pooled endpoint does not support LISTEN/NOTIFY (unverified). The deployed demo must work without a paid service.

## ADR-009 Project `.claude/` carries agents and build/enhance skills only (2026-11-29)

Copied from the factory. No project `.claude/settings.json` and no `.mcp.json` (both trigger per-project trust prompts that block the headless handoff). E2E runs through `pnpm test:e2e` and the cmux browser.

## ADR-010 Vercel: root `apps/web`, protection on all deployments (2026-11-29)

Project `teamboard-saas` (rootDirectory `apps/web`, `ssoProtection.deploymentType: all`). Env for production and preview: `DATABASE_URL`, `BETTER_AUTH_SECRET` (sensitive), `AI_PROVIDER=replay`, `BILLING_PROVIDER=fake`, `DAILY_LLM_CALL_LIMIT=200`. `BETTER_AUTH_URL`, `DATABASE_URL_APP` and `DEMO_MODE` are added in Stage B once auth and the RLS role exist. Scaffold deploy: verify-private PASS on production and deployment URLs.

## ADR-011 PRD assumptions accepted at scaffold (2026-11-29)

PRD assumptions A1-A12 stand as written; Stage B turns each into its own ADR. A6 (demo sign-in) is flagged for the security reviewer.
