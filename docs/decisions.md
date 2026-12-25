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

Update 2026-12-24: the deployment is public, with Deployment Protection off (ADR-049).

## ADR-011 PRD assumptions accepted at scaffold (2026-11-29)

PRD assumptions A1-A12 stand as written; Stage B turns each into its own ADR. A6 (demo sign-in) is flagged for the security reviewer.

## ADR-012 Realtime transport: SSE tail of `board_events` with in-process hints (A1, resolves ADR-008) (2026-11-29)

The default `RealtimeTransport` is `pg-tail`: one route handler per board answers `text/event-stream` (or JSON for polling) by reading `board_events` after the client's cursor inside an org-scoped transaction, then waits for an in-process hint or `REALTIME_POLL_MS` (500 ms) and reads again.
Streams close after `REALTIME_STREAM_MAX_MS` (25 s), so membership and role are checked again on every reconnect and no function nears Vercel's 300 s cap; the client reconnects from its last sequence, falls back to 2 s JSON polling after three failed streams, and pauses while the tab is hidden.
LISTEN/NOTIFY is rejected as the default: Neon's pooled endpoint does not support it (Neon docs, read 2026-11-29), each stream would pin a direct connection, and a dropped listener loses notifications, so the tail query would be needed anyway.
Vercel WebSockets and managed services are rejected because they need an external pub/sub store or a new key (PRD non-goal). `memory` serves tests.
Expected latency: near-immediate on the same instance, about one poll interval across instances. Cost: an open, visible board tab keeps the Neon compute awake.

## ADR-013 Board log: gap-free per-board sequence under the board row lock (A1, A8) (2026-11-29)

Every board mutation first runs `UPDATE boards SET last_seq = last_seq + 1 ... RETURNING last_seq`. The row lock is held until commit, so sequence order equals commit order and a tailing reader can never skip a row that commits late (the failure mode of a global identity column).
Events store the resulting state of the task (column, position, version, fields), not the intent, so applying one twice is a no-op and last-writer-wins is defined by `seq`.
`UNIQUE (board_id, seq)` and `UNIQUE (board_id, mutation_id)` make a retried mutation return its original event. Task IDs are generated on the server; a pending task is keyed by its mutation ID until the event arrives.
Cost: writes to one board are serialized, which is acceptable for a kanban board.

## ADR-014 Auth and organization model (A2) (2026-11-29)

Better Auth email and password, email verification off, organizations plugin with four roles generated from the shared permission matrix; accepting an invitation requires a session whose email equals the invited address.
`OrgContext` (user, organization, role) comes from the session's active organization plus a membership row read on every request. URLs carry no organization identifier, so a board of another organization is a 404 even for a user who belongs to both, until they switch.
The Better Auth HTTP handler exposes an allowlist (sign-up, sign-in, sign-out, get-session, demo sign-in in demo mode). Organization mutations go through our server actions, which call `auth.api.*`, because the plugin's own HTTP endpoints would bypass seat limits and audit.
Those calls run inside our transaction: the Drizzle adapter receives a proxy that resolves to the AsyncLocalStorage-bound transaction, so the membership change, the limit check and the audit row commit together. Fallback if the adapter cannot run on a transaction object: per-organization row lock held by our transaction, Better Auth call last, compensating cancel on commit failure.
Known limit: with verification off, anyone inside the protected deployment who holds an invite link can register the invited address. Accepted for a synthetic demo; the production fix is verification with a real email provider.

Update 2026-12-24: the demo is public now, so the known limit applies to anyone who holds an invitation link. The seeded organizations refuse invitations (ADR-049).

## ADR-015 RLS on Neon: node-postgres, transaction-local context, SQL-created app role (A3) (2026-11-29)

Runtime uses node-postgres through Drizzle as role `teamboard_app` on Neon's pooled endpoint: one driver locally, in CI and on Vercel; `@neondatabase/serverless` is dropped.
Each request path is one transaction that starts with `select set_config('app.org_id', $1, true)`. The setting is transaction-local, which is what PgBouncer transaction pooling requires (Neon docs recommend `SET LOCAL`, read 2026-11-29).
Tenant tables enable RLS with one policy, `organization_id = app_org()` for USING and WITH CHECK; `app_org()` turns a missing or empty setting into NULL, so no context reads and writes nothing.
`teamboard_app` is created by SQL in a migration, never in the Neon console (console roles join `neon_superuser`, which has BYPASSRLS). RLS is ENABLE rather than FORCE so the owner can migrate and seed, and the app refuses to serve when its role is owner, superuser or BYPASSRLS.
Tables are classed tenant, auth or system and a catalog test fails on an unclassified one. System paths (webhook, jobs) resolve the organization through one SECURITY DEFINER lookup and then run under the same policy as a system actor.
Not verified: a SQL-created role logging in through Neon's pooler. If it is refused, the app role uses the direct endpoint.

## ADR-016 Stripe provider scope and contract fixtures (A4) (2026-11-29)

The `stripe` provider implements the same `BillingProvider` interface, is unit-tested with a mocked SDK client and is exercised only locally with test keys and `stripe listen`. The deploy always runs `fake`.
Signature checks for both providers use the static `Stripe.webhooks.constructEvent` with a 300 s tolerance, so verification needs no API key.
Snapshot events plus re-fetch. No Stripe account exists, so contract fixtures are transcribed from the public API reference for the SDK's pinned API version and labelled as transcribed; the fake's payloads must satisfy the SDK types at compile time and contain every key path the handler reads.
stripe 23.2.0 per ADR-003. The API version string is read from the installed SDK, not hard-coded (the value in ADR-003 was not checked against the SDK).

## ADR-017 Webhook processing: persist and enqueue, acknowledge, drain with `after()` plus sweep (A5) (2026-11-29)

The handler verifies the raw body, resolves the organization from the customer ID, and in one transaction upserts `webhook_events` (primary key = provider event ID) and inserts one `jobs` row, then returns 2xx. A repeated delivery only increments `delivery_count`.
Processing runs after the response through Next `after()` and again on any later trigger (next webhook, billing page load, owner "Retry"). Jobs are claimed with `FOR UPDATE SKIP LOCKED`, retried with backoff up to 5 attempts, and stale locks are reclaimed.
The processor takes a per-organization advisory lock, re-fetches the subscription from the provider inside it, writes `subscriptions` and one audit row only if the state changed, and marks the event processed in the same transaction.
No scheduled sweep: the demo does not need one and a cron invocation was not verified to pass Deployment Protection. A production deployment would add it.

Update 2026-12-24: a repeated delivery, or "Retry", also queues an event again when all of its attempts have failed.

## ADR-018 Fake billing delivers signed payloads in process (A4, A5) (2026-11-29)

`fake` keeps its customers, checkout sessions, subscriptions and events in `fake_billing_objects` (it stands in for Stripe's servers), builds Stripe-shaped event JSON, signs it with `BILLING_FAKE_WEBHOOK_SECRET` through `Stripe.webhooks.generateTestHeaderString`, and calls `handleWebhookRequest(rawBody, signatureHeader)` directly.
That function is the whole body of the webhook route handler, so the demo runs the production verification, dedupe and job path with no HTTP request for Deployment Protection to intercept. No bypass is configured.
Locally and in tests the same payloads are also POSTed to the route over HTTP. Redeliver re-signs the stored payload with a fresh timestamp and the same event ID.

## ADR-019 Demo sign-in as a conditional Better Auth plugin (A6) (2026-11-29)

A small Better Auth plugin adds `POST /api/auth/demo/sign-in`. It is placed in the plugin list only when `DEMO_MODE=true`, so without the flag the route does not exist (404), and it creates a normal session only for emails in the seed manifest.
Seeded users have no credential account, so they cannot be signed into through the password form. The e2e suite uses the same endpoint.
Fallback if the plugin API differs in the pinned version: a server action that signs in with a per-deployment password derived from `BETTER_AUTH_SECRET`.
Superseded by ADR-049 for the public demo: `DEMO_MODE` is safe only behind Vercel Authentication; `verify-private.sh` after each deploy is the control. Demo reset from the palette is cut (ADR-026); `pnpm db:seed` stays and re-anchors dates.

## ADR-020 Plan limits and plan state (A7) (2026-11-29)

Seats (members plus unexpired pending invitations) and boards are count limits: the write transaction locks the organization's `subscriptions` row `FOR UPDATE`, counts, compares with `PLAN_LIMITS`, then inserts.
AI actions use one atomic upsert on `usage_counters` that increments only while below the limit.
Plan follows the provider subscription status: `active`, `trialing` and `past_due` give Pro; `canceled`, `unpaid`, `incomplete_expired` or no subscription give Free. A downgrade deletes nothing and only blocks new creates.
Every organization gets a Free `subscriptions` row in the transaction that creates it, so the lock target always exists.

## ADR-021 Drag and drop, ordering and client data layer (A8) (2026-11-29)

`@dnd-kit/core` with `@dnd-kit/sortable` (verify latest stable at install): stable API and a built-in keyboard sensor with announcements, while `@dnd-kit/react` is still 0.x. The drag layer loads only for roles that may move tasks.
Order is a fractional index string computed on the server under the board lock (`fractional-indexing`, verify at install), stored with `COLLATE "C"` and compared bytewise on the client.
Client state is a pure `SyncEngine` in `packages/shared` (confirmed state at a sequence plus pending mutations rebased on top) bound with `useSyncExternalStore`; server actions return the resulting events.
No TanStack Query. `useOptimistic` is not used on the board: optimistic entries must outlive one action (retries, reconnects) and reconcile against a stream, which the pending queue models directly.

## ADR-022 Rate limiting from Postgres (2026-11-29)

`/api/auth/*` uses Better Auth's limiter with `storage: "database"` and custom rules for sign-in and sign-up (5 per 60 s per IP from `x-forwarded-for`); limits come from env so the e2e production build can raise them.
Better Auth does not limit `auth.api` calls made on the server (its docs, read 2026-11-29), so server actions use a fixed-window counter in `rate_limits` (`INSERT ... ON CONFLICT DO UPDATE ... RETURNING count`): invitations 10 per 10 minutes per actor and organization, demo sign-in 20 per minute per IP.
No Upstash. Counts are approximate at window edges, which is acceptable for abuse control.

Update 2026-12-24: demo sign-in is limited by Better Auth's limiter with the sign-in rule (`AUTH_RATE_LIMIT_SIGN_IN_MAX`, default 5 per 60 s), not 20 per minute. Write limits were added in ADR-051 and ADR-054.

## ADR-023 Evals: custom Vitest runner, dev and held-out splits, committed-score gate (A10) (2026-11-29)

Custom runner under `apps/web/evals` with versioned JSONL datasets (`v1`, splits `dev` and `heldout`). Prompts are tuned on `dev` only and only `heldout` scores are published.
Live runs use `claude-cli` (subscription, separate daily bucket) and write a results file with provider, model, date and dataset hash.
CI runs `evals:check`, which fails when a committed score is below its PRD target or the dataset hash differs from the results, plus the deterministic scorers (schema validity, field match, citation validity, injection markers) against the committed recordings.
The judge is the same model family as the generator and the sentences have one labeller; `docs/evals.md` states both limits.

## ADR-024 Observability and HTTP surface (A11) (2026-11-29)

One JSON log line per endpoint invocation: request ID, endpoint, organization, user ID, outcome, duration. No payloads, no emails.
AI calls are wrapped in an `@opentelemetry/api` span, which is a no-op without an SDK; exporter wiring is cut (ADR-026).
Route handlers: auth, billing webhook, board events (SSE or JSON), AI summary stream, health. Everything else is a server action or a server-component query. The summary stream is a fifth handler beyond the four the PRD lists, because it streams.
No OpenAPI. pgvector stays in the image, unused.

## ADR-025 Endpoint kit and inventory registry (2026-11-29)

Every server action, server-component query and route handler is created by `defineAction`, `defineQuery` or `defineRoute` in `src/server/endpoints/<group>.ts`, which fixes the order: session, membership, Zod, permission matrix, org-scoped transaction, handler.
`src/app` may import endpoints only (ESLint boundary), and `"use server"` lives only in `src/app/_actions/<group>.ts`.
Each group ships `__cases__/<group>.cases.ts`. The isolation and permission suites iterate all case files, and the inventory test fails when an export in `_actions` or a `route.ts` is not a registered endpoint, or a registered endpoint has no case.
One file per group keeps parallel tasks off shared files. The isolation suite runs twice, as the app role and as the owner (RLS bypassed), so each layer is proven without the other.

## ADR-026 Plan size: 40 tasks at the 300-line cap, all four A12 cuts applied (A12) (2026-11-29)

Must-scope is about 11,000 hand-written lines. At the factory's 300-line cap per task (churn-radar retro) that is 40 tasks, not 20; at 20 tasks the average would be about 550 lines, the size that hit turn limits before.
All four A12 cuts are applied: OpenTelemetry export, the `api` LLM provider, audit log filters, demo reset from the palette. They are listed in `docs/plan.md` as optional Harden items, restored in reverse order if capacity allows.
The cap is kept and the task count exceeded, rather than cutting protected scope. `docs/plan.md` has a merge map to 20 pull requests if the owner prefers fewer, larger ones.
Never cut: the three flows, the isolation and permission suites, the webhook idempotency tests, the convergence test.

## ADR-027 AI guardrail mechanics (2026-11-29)

The model never sees database IDs: members and columns are passed as per-request aliases (`m1`, `c2`) and tasks by their per-board number (`T17`), mapped back on the server. An unknown alias is dropped and flagged, so an ID outside the organization cannot be produced.
Task text goes in delimited data blocks, and the system prompt carries a canary string so a leak is detectable in evals.
The weekly summary is requested as JSON Lines. Each line is Zod-validated and citation-checked before it is streamed, so unvalidated model text never reaches the browser.
Replay is keyed by a hash of the normalized input and re-anchors recorded date offsets to today.

## ADR-028 Test and seed database safety (2026-11-29)

The local `.env` points `DATABASE_URL` at Neon, so Vitest integration suites and Playwright use `DATABASE_URL_TEST` only and refuse any host that is not local. Each Vitest worker gets its own database cloned from a migrated template.
`db:seed` refuses a non-local host unless `SEED_ALLOW_REMOTE=1`, which the Ship step sets deliberately.
Parallel agents use their own Compose project and port (`PG_PORT`), never the shared `:5432` instance.
After T01 no fan-out task edits `package.json` or the lockfile, and after T02 none adds a migration; exceptions are serialized by the orchestrator.

## ADR-029 Schedule the plan as the 20-PR merge map (2026-11-29)

The architect's 40 tasks are scheduled as the plan's "Merge map to 20 pull requests" (M01-M20); each PR carries all listed task IDs in its title, e.g. "(M01: T01+T02)".
Why: Stage B was stopped six times by the 5-hour usage limit before any code landed; each PR pays a fixed gate cost (CI, e2e-verifier, code-reviewer, security-reviewer), so halving the PR count is the largest saving. The build skill also caps plans at 8-20 tasks.
Cost: about 550 hand-written lines per PR instead of 300. Implementers push WIP early and may split a PR along its task boundary (one PR per T-pair half) if they run out of turns; the ledger records the split.

## ADR-030 Hand-written Better Auth schema with a drift guard (2026-11-29)

`@better-auth/cli` is not installable here (the registry returns 403), so `apps/web/src/db/schema/auth.ts` is hand-written instead of generated, which deviates from architecture section 7.
The test `db/__tests__/auth-schema-drift.test.ts` builds `createAuth` and compares the table and column names, and NOT NULL for required fields, with `(await auth.$context).tables`.
Because the schema freezes after T02 (ADR-028), any Better Auth upgrade or option change that alters its tables fails this test instead of surfacing as a runtime error in T03.

## ADR-031 Endpoint kit details settled in M02 (2026-11-29)

ADR-014's transaction-bound adapter works in better-auth 1.7.28: a Proxy over the Drizzle handle resolves each property access to the AsyncLocalStorage transaction, and `createInvitation` inside `withOrgTx` rolls back with it (the ADR-014 fallback is not needed).
The pipeline follows plan T04 (session, membership, Zod, `can()`, transaction); handlers are `(ctx, tx, input, meta)`; `user` access runs in `withSystemTx`, `public` runs with no transaction.
The registry rejects duplicate IDs except under `next dev`, where hot reload re-evaluates modules. Cross-origin is judged only when an `Origin` header is present (browsers always send it on cross-site writes).
Cost: the auth HTTP route is not yet a registered `defineRoute`; T05 converts it together with health.

## ADR-032 Suites, org-scoped transactions and organization endpoints (M03) (2026-11-29)

`OrgTx` is a type-level brand on the transaction `withOrgTx` hands to `org` handlers; `writeAudit`, `assertWithinLimit` and `consumeAiAction` accept it only, and `enterOrg(tx, ctx)` (in `system-context.ts`) scopes a `user` or system transaction, as `org.create` does for the new organization, so audit and subscription rows commit with it.
Permission-matrix cells with no endpoint yet are listed in `__suites__/pending-cells.ts`; the inventory fails on an unlisted gap and on a listed cell that gained an endpoint, so each endpoint task deletes its own lines.
The harness `reset()` re-seeds both organizations with the same IDs after every suite call, so permitted destructive calls (`org.delete`) are exercised without rebuilding sessions.
Organization, member and session tables are touched only in `server/auth/organizations.ts`; `org.setActive` updates all of the user's sessions, and `org.delete` writes no audit row because the trail cascades with the organization.

Update 2026-12-24: `org.setActive` changes only the calling session (ADR-051).

## ADR-033 Eval runner shape (M16b) (2026-11-29)

The runner scores an `EvalSubject` (`draftTask`, `summarize`, `systemPromptCanary`) that answers in the dataset's vocabulary (seed aliases, column names, day offsets) and reports the model's first output's schema validity plus the items before citation stripping, so validity is measured on what the model wrote.
`replay` and `claude-cli` runs score the product subject (`evals/runner/product.ts`: the real `runDraft` and summary prompt, members and columns passed with seed aliases as IDs, a canary planted in the system prompt for leak checks); `--provider fake` runs a label oracle into a temp directory to check the pipeline. `evals:check` rejects any compared run with errored cases (a replay miss or exhausted guard would otherwise pass the injection suite).
One results file per date, provider and model holds one run per suite and split (re-running a suite replaces its run). `evals:check` compares the latest held-out, non-fake run of each suite; field match counts standard sentences only, invented assignees count over every NL-suite case (hostile sentences belong to the injection suite), and live provider calls (including the sonnet judge) consume the `eval` daily bucket.

## ADR-034 Billing drains run one at a time per process; signatures dated ahead are rejected (M15) (2026-11-29)

Every delivery schedules a drain, and each drain holds a pooled connection while it waits for the organization's advisory lock. The drain holding the lock needs a connection too (the fake provider reads its state through the same pool of 5), so a burst of overlapping drains filled the pool and hung the processor. `drainBillingJobs` now queues drains in-process; a waiting drain holds no connection, and the one running claims everything due. Across processes the advisory lock still serializes per organization.
`verifySignature` also rejects a header whose timestamp is more than 300 s in the future: the SDK only checks the past side, so a signature dated ahead would have stayed replayable.

## ADR-035 Eval recordings, demo recordings and repricing (M17) (2026-11-30)

Live eval runs record every call (judge included) through a record-through provider into `fixtures/llm/replay/evals/`, outside the app's static replay index; CI replays them and must reproduce the committed scores exactly, so published numbers are tied to committed outputs and prompt drift fails.
Demo recordings are made separately by `evals/demo.ts` from the real repository and product code on a seeded database (no eval canary, so keys match the app's); a DB test re-seeds with another reference date to prove the hits.
The price table was verified against the Claude API pricing page (Haiku 5.5, Sonnet 5.5) after the runs; costs were re-priced from the recorded usage, not re-run. `REQUIRED` is now true.

## ADR-036 Replay summary window ends at the seed reference instant (M20c)

The summary prompt carries day offsets relative to "now", and the demo recordings were made with now = the seed reference instant (ADR-035). With the real clock a replayed summary missed as soon as the calendar day moved past the seed. In `replay` mode, when `SEED_REFERENCE_DATE` is set, `summaryNow()` returns that date at 12:00 UTC (the rule `db:seed` uses); live providers always use the real clock. Without the variable the behaviour is unchanged. The e2e server sets it, so flow 3 gets a recorded summary.

Superseded by ADR-050 (2026-12-24).

## ADR-037 Exhausted monthly AI quota refuses replay too; H4 "replay keeps working" is for the daily guard (H4)

The PRD (replay keeps working when budgets run out) and architecture (every call, replay included, consumes a monthly AI action) disagree. Decision: the monthly quota applies to replay, so an exhausted quota returns `limit_reached` with the upgrade prompt in every mode; the daily guard is live-only, so replay still works when it is exhausted. H4 e2e asserts replay only in the daily-guard case.

Update 2026-12-24: the locked demo organizations are an exception and still get recorded answers (ADR-051).

## ADR-038 Coverage floors by glob, web floors gated on the test database (H6)

Core logic named in the plan (permissions, plan limits, ordering, reducer, AI schemas, limit enforcement, webhook handler, AI validators) must clear 80% on all four metrics per file; the tenant-scoped repository clears it over its directory, because what is left there is unreachable defensive fallback code. The web thresholds are only set when `DATABASE_URL_TEST` is present: without a database the repository and handler files are mostly unexecuted and a red run would say nothing about test quality. CI always has the database, so the gate is always on there.

## ADR-039 Lighthouse gate: warm-up, median of 5, CPU slowdown calibrated to the host (H1)

Board TBT failed CI at 211-324 ms (budget 200) but was 0-24 ms locally. Cause: not app code (dnd-kit and cmdk are lazy; board first load is react-dom hydration only). Lighthouse's simulated 4x CPU slowdown assumes a fast host; CI runners score a BenchmarkIndex of about 2700-2900 vs 4250 on the reference machine, and react-dom evaluation took 540 ms there vs 170-200 ms, with per-run TBT ranging 42-360 ms in one job. Decision: budgets unchanged; the audit discards one warm-up run, takes the median of 5, and sets `cpuSlowdownMultiplier = 4 * benchmarkIndex / 4250` (clamped to 1-4) from the warm-up's measured host benchmark, so the gate measures the app rather than the runner. No retries.

## ADR-040 Zero-config `pnpm demo` with a pinned seed date and per-run secrets (v1.0.1)

`scripts/demo.mjs` (Node and Docker only) migrates, seeds and serves a production build in replay mode with fake billing and `DEMO_MODE=true`. Secrets are generated per run and never written to disk, so no `.env` is needed. It pins `SEED_REFERENCE_DATE` for the seed and the server because the replayed weekly summary is keyed on the board content and window (without the pin it only matched around 12:00 UTC) and raises the sign-in rate limit, which a throwaway one-click demo would exhaust at the default of 5. Rejected: a seeded `.env` committed to the repo (secret-shaped literals) and a second compose profile (more moving parts). The media script `scripts/capture-demo.mjs` encodes the GIF in JavaScript with pinned devDependencies (`gifenc`, `pngjs`) copied from pr-review-copilot, so nothing is installed system-wide.

## ADR-041 Stripe Test Mode suite runs the real pipeline behind `stripe listen`, skipped by default (v2)

The adapter was only unit-tested with a mocked SDK. `stripe-live.test.ts` drives the real adapter and the real webhook pipeline (route handler, verification, jobs, processor, Postgres) against Stripe Test Mode. Webhooks arrive through `stripe listen` to a local server on the app's route path; the CLI's own signing secret is used. The suite is skipped unless `STRIPE_LIVE=1` and a test key are present, so CI and `pnpm test` never call Stripe, and the deploy keeps the fake. Secrets are mapped into the child process only. Rejected: hosted Checkout automation with a browser (flaky, adds a dependency) and test clocks (renewal is not a handled flow).

## ADR-042 MCP tools are query endpoints; transports are in-process and stdio (v2)

The six tools are `defineQuery` endpoints (`mcp.<tool>`), so context checks, the permission matrix, Zod input, the tenant transaction (RLS) and the isolation, permission and inventory suites apply without a second pipeline. `createTeamboardMcp(ctx)` serves them over any SDK transport; the in-app agent calls `callTool` in-process and the claude-cli provider launches `scripts/mcp-stdio.ts` through `--mcp-config`. No HTTP route: a network endpoint would need its own auth and gains nothing. SDK pinned at 1.32.2.

## ADR-043 The MCP server is read-only (v2)

Tools only read through the tenant-scoped repository and are annotated `readOnlyHint`. No tool creates, updates or deletes; changes still go through the same actions as manual edits after a user confirms (invariant 5). Free text in results is tagged untrusted and truncated. Rejected: write tools behind a confirmation flag, because task text is attacker-controlled input and a model could be steered to call them.

## ADR-044 The organization is bound outside the model's reach (v2)

The in-app path builds one `OrgContext` from the session when a run starts and closes over it; stdio binds from an HMAC-signed, expiring launch token (secret: `BETTER_AUTH_SECRET`) minted from a session context, then re-reads the membership from the database so a removed member loses access. Tool inputs are strict objects without organization or user fields, so a model-supplied org is rejected, not ignored. Tests drive a fake agent that obeys injected task text.

## ADR-045 One agent runner; replay re-executes recorded tool calls in-process (v2)

`runAgent` serves the three features. Live (`claude-cli`) it launches `claude -p` against the stdio MCP server with built-in tools off and only the feature's read tools allowed, and records calls from the event stream. Replay and fake return a trace (calls plus answer) that the runner executes through `createTeamboardMcp`, so a deployed demo shows real evidence without a model. At most 8 tool calls per run; tools outside the feature's list are refused and recorded. Rejected: a multi-turn replay keyed on tool results (keys would drift with ages and dates).

## ADR-046 Triage suggestions are never applied by the run; approval is per suggestion (v2)

Task text is attacker-controlled, so the run only reads. The answer names tasks by board number and is validated against the open tasks and members of the org; the rest is dropped. `ai.triageApply` needs `task:update`, takes one suggestion, runs through the locked, versioned update path and writes `task.triage_applied` (run id, provider as source) in the same transaction. The provider in the audit event comes from the run row, not the client. Rejected: persisting suggestions server-side (a second state to expire and secure; the approving human is already authorized).

## ADR-047 Evidence is the recorded tool calls; citations are checked against the org's data (v2)

A bottleneck finding cites call numbers and survives only with a recorded, successful call. Arguments and result previews are removed for roles without `audit.read`. Digest citations are audit event ids checked against `audit_events` of the organization; unknown or foreign ids are stripped and an item with none left is dropped. Recordings are real `claude-cli` runs kept in `fixtures/llm/agent`, separate from the T33 set so its provider assertions stay true.

## ADR-048 Agent evals run the real agent live; CI re-scores the committed answers (v2)

`pnpm evals:agent` seeds one synthetic organization per case (plus a foreign one) and runs `runAgent` with `claude-cli` over the stdio MCP server, N repeats per case, scoring with the product validators. Proportions carry Wilson 95% intervals, per-run means a case-clustered bootstrap. Each run consumes one `eval` daily-guard unit; a used-up guard refuses to start or stops the run, and the results say so. The results file keeps every answer and tool call, so the CI `evals` job re-scores them with no model and no database, and `evals:check` gates the latest held-out run, its dataset hash and its prompt hash. Rejected: replaying agent recordings in CI (the tools need Postgres, and the job has none) and promptfoo (a second harness beside the existing Vitest one).

## ADR-049 The public demo is shared, so seeded organizations are locked (2026-12-24)

The deployment is public with `DEMO_MODE=true`: anyone can become a seeded owner with one click. With `DEMO_MODE` on, `server/kit/demo-guard.ts` makes the server refuse, for the two seeded organizations, deletion, every membership and invitation change (accepting an invitation made before the lock included), and renaming or archiving a seeded board. Tasks, new boards, AI runs and fake billing stay writable because they are what the demo shows.
Organizations that visitors create themselves are not affected, so those flows can still be tried after sign-up.
Accepted risk: a visitor can leave junk tasks or text on a seeded board. There is no scheduled reset; `pnpm db:seed` restores the data. Rejected: a read-only demo (it would hide the realtime board and the audit log) and a reset endpoint (it would need the owner database role at runtime). Replaces the last paragraph of ADR-019 and PRD assumption A6.

## ADR-050 The replayed weekly summary belongs to the seeded board, not to its content (2026-12-24)

Under ADR-036 the summary hit its recording only with `SEED_REFERENCE_DATE` set to the seeded date and with an untouched board. The live demo had neither for long. In replay mode a seeded board now always gets its own recording, and the counts window ends at the board's seed instant (its creation time plus the fixed seed age). The page says that the text is a recorded answer for the week ending on that date and leaves out later changes. Other boards still answer `replay_miss`, with a message about boards. Replaces ADR-036.

## ADR-051 Demo users are shared accounts: fixed memberships, per-address limits, replays never run out (2026-12-24)

ADR-049 locks the seeded organizations, but on the public demo the seeded users are shared too. With `DEMO_MODE` on they may no longer create an organization or accept an invitation; a visitor's own account still can. Changing the active organization now affects only the calling session, in every mode.
Creating organizations, boards and tasks and running AI are limited per 10 minutes (`server/kit/write-limits.ts`): per user normally, per client address (stored hashed) on the demo, because a per-user limit there would let one visitor block all the others.
Recorded answers cost nothing, so on the locked organizations they are counted but still served when the monthly quota is used up; live calls are refused, and every other organization keeps ADR-037.
Accepted: the limits slow a script down, they do not cap the total growth of the demo database, and visitors behind one address share a limit. The address comes from `x-forwarded-for`, which the hosting proxy must set.

## ADR-052 AI requests charge first and refund on failure; no transaction is open during a model call (2026-12-24)

The monthly quota was charged in the request's transaction, which stayed open for the whole model call. The counter row stayed locked, so the AI calls of one organization ran one after another, and each held one of the five pooled connections. Replay answers fast, so the demo did not show it.
Endpoints that call a model now declare `tx: "own"` in their access and go through `runCharged`: a short transaction loads the input and charges, the model runs with no transaction open, and a second one records the run, or gives the action back if the call failed. A failed run now counts against the 10-minute write limit.
Accepted: a process that dies during the call leaves one action charged. Rejected: charging after the answer (parallel calls could pass the limit) and a reservation table with expiry (a migration, for one lost action per crash).

## ADR-053 Removing a member is a change to the board, with events (2026-12-24)

`members.remove` and `members.leave` cleared the assignee of the member's tasks without a version or a board event, so open boards kept the old assignee and their cursor said they were current. They now lock each affected board in id order, bump the task versions and append one `task.updated` per task in the same transaction.

## ADR-054 Task edits have a limit, and limits count networks under a keyed hash (2026-12-24)

Amends ADR-051. Every edit or move of a task adds a board event and an audit row, so `tasks.update` and `tasks.move` now share a limit of 300 per 10 minutes and caller (`TASK_EDIT_RATE_LIMIT_MAX`). A retry with a known `mutationId` is answered before the limit.
On the demo the caller is the address, now an HMAC with `BETTER_AUTH_SECRET` instead of a plain SHA-256, because the space of IPv4 addresses is small enough to match plain hashes. One IPv6 connection usually has a whole /64, so those addresses count as one caller.
Counters older than an hour are deleted, once per server instance and then at about 1% of the limited calls, on a separate connection. No migration: the app role already may delete from `rate_limits`.
Accepted: visitors behind one address share the edit limit too, and the limits still do not cap the total growth of the demo database.

## ADR-055 A triage approval carries the task version and a signature of the suggestion (2026-12-25)

`ai.triageApply` checked that the run existed, but took the values from the request and did not compare the task's version. An approval could undo a newer edit, and the audit log could name a run as the source of a value it had not suggested.
Each suggestion now has the task version it was computed from and an HMAC (`BETTER_AUTH_SECRET`) over organization, board, run, task, version and values. A mismatch is `invalid_input`, a changed task is `stale`, and approvals count as edits for the write limit.
Rejected: storing the suggestions, which needs a migration. Accepted: suggestions on screen when the secret changes, or when this version is deployed, must be generated again.

## ADR-056 Assigning a task holds the membership row (2026-12-25)

Amends ADR-053. An assignment that had checked the membership but not yet committed was invisible to a removal running at the same time, so the task stayed assigned to a former member.
Writers that assign a task now take the member row `FOR KEY SHARE` before the board lock, and a removal deletes the member row before it unassigns. The delete waits for assignments in flight, and the unassignment then sees them. The order is the same everywhere, membership first and boards second.
Tasks left assigned to a former member by the old code are not repaired here.
