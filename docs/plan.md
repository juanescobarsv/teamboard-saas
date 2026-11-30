# TeamBoard build plan (Stage B)

Written 2026-11-29 from `docs/prd.md`. Read `docs/architecture.md` first: it fixes the module layout, the endpoint kit, the table list and the file ownership this plan relies on. Decisions are ADR-012 to ADR-028 in `docs/decisions.md`.

## Size of the plan (read this before scheduling)

- **40 tasks, not 16 to 20.** Must-scope is about 11,000 hand-written lines. The 300-line cap per task was treated as the hard constraint, because tasks above it hit implementer turn limits on the last project. Twenty tasks would average about 550 lines each.
- All four PRD A12 cuts are applied (see "A12 cuts"). They do not close the gap; nothing on the never-cut list is touched (ADR-026).
- If fewer, larger pull requests are preferred, "Merge map to 20 pull requests" at the end pairs tasks along the dependency chain. It is not the recommended path.
- Foundation is 11 sequential tasks. Fan-out is 5 waves of at most 8 parallel tasks.

**What counts toward the cap:** hand-written source, tests and config. Not counted: `pnpm-lock.yaml`, drizzle-generated SQL and `drizzle/meta`, the generated Better Auth schema, `fixtures/**`, `evals/datasets/**`, `evals/results/**`, screenshots. If the hand-written diff of a task passes about 350 lines, the implementer stops, pushes what satisfies a subset of the acceptance criteria, and reports the split to the orchestrator.

## Rules for every task

1. Tests first for the acceptance criteria. `pnpm typecheck && pnpm lint && pnpm test && pnpm build` green; e2e on touched flows once T11 exists.
2. Touch only the files under "Owns". Parallel tasks in a wave own disjoint files by design.
3. **Frozen after foundation:** `package.json` files and the lockfile (all dependencies and scripts are declared in T01), the database schema and migrations (all tables are created in T02), `eslint.config.mjs`, `.env.example`, `src/lib/env.ts`. A task that needs a change there says so and the orchestrator serializes it.
4. **Every new server action, query or route handler** is defined with the kit in `src/server/endpoints/<group>.ts`, exported from `src/app/_actions/<group>.ts` or a `route.ts`, and registered in `src/server/endpoints/__cases__/<group>.cases.ts`. The inventory test fails otherwise.
5. Permission checks only through `can()` from `@teamboard/shared/permissions`. Database access only through `server/repo` inside `withOrgTx`.
6. Every mutation writes its audit row in the same transaction.
7. Secret-shaped strings are built at runtime in tests. Integration tests use `DATABASE_URL_TEST` on a per-agent Compose project and port; never the Neon URL in `.env`.
8. UI tasks: tokens only (no hex values in components), numerals and IDs in Geist Mono, status as icon plus label, light and dark screenshots at 390 and 1360 in `docs/screenshots`.
9. No wall-clock assertion tighter than 1.5 s per case; measured numbers are reported in the PR.
10. Core-logic files (permissions, repository, limits, ordering, reducer, webhook handler, AI validators) reach at least 80% line coverage in the task that creates them.

Gate hints per task: C = code review, S = security review adds value, E = e2e verification adds value. The build skill decides; the hints are there to keep 40 pull requests affordable.

## Task index

| ID  | Title                                                                     | Wave       | Deps               | Agent         | Est. lines | Gates |
| --- | ------------------------------------------------------------------------- | ---------- | ------------------ | ------------- | ---------- | ----- |
| T01 | Database runtime, app role, migration pipeline, CI Postgres, dependencies | Foundation | none               | implementer   | 290        | C S   |
| T02 | Schema with RLS and DB-layer isolation suite                              | Foundation | T01                | implementer   | 310        | C S   |
| T03 | Auth server: Better Auth, permission matrix, OrgContext                   | Foundation | T02                | implementer   | 320        | C S   |
| T04 | Endpoint kit core, logging, import boundaries                             | Foundation | T03                | implementer   | 270        | C S   |
| T05 | Inventory test, isolation and permission suites                           | Foundation | T04                | implementer   | 300        | C S   |
| T06 | Audit writer, limits, rate limit, organization endpoints                  | Foundation | T05                | implementer   | 310        | C S   |
| T07 | UI primitives (Precision Console, light and dark)                         | Foundation | T01                | implementer   | 290        | C E   |
| T08 | App shell, theme, badges, command bus, shortcut registry                  | Foundation | T06, T07           | implementer   | 250        | C E   |
| T09 | Deterministic seed and `pnpm setup`                                       | Foundation | T03                | implementer   | 300        | C     |
| T10 | Auth pages, onboarding, organization switcher, demo sign-in               | Foundation | T08, T09           | implementer   | 290        | C S E |
| T11 | e2e harness and CI e2e job                                                | Foundation | T10                | implementer   | 200        | C E   |
| T12 | Members and invitations endpoints                                         | 1          | T06                | implementer   | 300        | C S   |
| T13 | Boards endpoints and boards page                                          | 1          | T06, T08           | implementer   | 300        | C S E |
| T14 | Board core in `packages/shared`                                           | 1          | T03                | implementer   | 320        | C     |
| T15 | BillingProvider interface and fake provider                               | 1          | T06, T09           | implementer   | 300        | C S   |
| T16 | LLM core: providers, quota, daily guard, `ai_calls`                       | 1          | T06                | implementer   | 300        | C S   |
| T17 | Realtime transport and events route                                       | 1          | T06                | implementer   | 290        | C S   |
| T18 | Audit log page and board activity feed                                    | 1          | T06, T08           | implementer   | 260        | C E   |
| T19 | Eval datasets v1                                                          | 1          | T09                | eval-engineer | 120 + data | C     |
| T20 | Task endpoints: snapshot, create, update, move                            | 2          | T13, T14, T17      | implementer   | 300        | C S   |
| T21 | Webhook pipeline: verify, persist, acknowledge, jobs, processor           | 2          | T15                | implementer   | 320        | C S   |
| T22 | Members page and accept-invite page                                       | 2          | T12, T10           | implementer   | 270        | C E   |
| T23 | `claude-cli` provider and record script                                   | 2          | T16                | implementer   | 260        | C S   |
| T24 | NL task draft (server)                                                    | 2          | T16, T13           | implementer   | 290        | C S   |
| T25 | Weekly summary (server, streaming route)                                  | 2          | T16                | implementer   | 300        | C S   |
| T26 | Eval runner and score gate                                                | 2          | T16, T19           | eval-engineer | 300        | C     |
| T27 | Realtime client: subscribe, reconnect, catch-up, polling                  | 2          | T14, T17           | implementer   | 250        | C     |
| T28 | Board page: server snapshot, store, columns, cards, live updates          | 3          | T20, T27, T18      | implementer   | 260        | C E   |
| T29 | Billing endpoints, billing page, fake checkout                            | 3          | T21                | implementer   | 320        | C S E |
| T30 | Webhook suites: idempotency, ordering, tamper, latency (never cut)        | 3          | T21                | test-engineer | 280        | C     |
| T31 | Stripe provider and billing contract tests                                | 3          | T15, T21           | implementer   | 270        | C S   |
| T32 | Convergence suite and transport latency (never cut)                       | 3          | T20, T17, T14      | test-engineer | 270        | C     |
| T33 | Recordings, judged eval run, `docs/evals.md`, CI evals job                | 3          | T23, T24, T25, T26 | eval-engineer | 150 + data | C     |
| T34 | Command palette and shortcut help                                         | 3          | T08, T13           | implementer   | 280        | C E   |
| T35 | Task dialog and optimistic create and edit                                | 4          | T28                | implementer   | 260        | C E   |
| T36 | Drag and drop, keyboard moves, board shortcuts                            | 4          | T28                | implementer   | 290        | C E   |
| T37 | AI UI: NL draft dialog and weekly summary page                            | 4          | T24, T25, T28, T33 | implementer   | 300        | C S E |
| T38 | e2e flow 1: `org-rbac.spec.ts` (never cut)                                | 5          | T22, T18, T35, T36 | test-engineer | 220        | C E   |
| T39 | e2e flow 2: `realtime-board.spec.ts` and latency spec (never cut)         | 5          | T34, T35, T36, T37 | test-engineer | 290        | C E   |
| T40 | e2e flow 3: `billing-limits.spec.ts` (never cut)                          | 5          | T29, T13, T37      | test-engineer | 200        | C E   |

Paths below are relative to `apps/web/src` unless they start with `apps/`, `packages/`, `.github` or `docs`.

---

## FOUNDATION (sequential, one implementer, merged before any fan-out)

Order: T01 to T11. If the orchestrator wants to shorten it, two pairs are parallel-safe because their files are disjoint: T07 alongside T02 to T06, and T09 alongside T04 to T08.

### T01 Database runtime, app role, migration pipeline, CI Postgres, dependencies

- **Owns:** `db/{client.ts,tx.ts,migrate.ts,assert-app-role.ts}`, `apps/web/drizzle/0000_*` (custom SQL: role, `app_org()`), `apps/web/scripts/{db-migrate.ts,db-setup-roles.ts}`, `test/{db-harness.ts,global-setup.ts,race.ts}`, `lib/env.ts`, `app/api/health/route.ts`, `apps/web/{package.json,vitest.config.ts,drizzle.config.ts,next.config.ts}`, `packages/shared/package.json` (dependency only), root `package.json`, `pnpm-lock.yaml`, `turbo.json`, `.env.example`, `docker-compose.yml`, `.github/workflows/ci.yml`.
- **Acceptance:**
  1. `pnpm db:migrate` applies migrations with the drizzle-orm migrator over `DATABASE_URL`; `pnpm db:setup-roles` gives `teamboard_app` LOGIN with the password parsed from `DATABASE_URL_APP`. The role has `rolsuper`, `rolbypassrls` and `rolcreaterole` false.
  2. `withOrgTx(ctx, fn)`: inside, `app_org()` equals the context organization; with a pool of size 1 the next transaction on the same connection sees `app_org()` IS NULL. `withSystemTx` never sets it. The transaction is reachable through AsyncLocalStorage (`currentTx()`).
  3. `assertAppRole()` throws when connected as owner, superuser or BYPASSRLS. `GET /api/health` returns 200 `{ db: "ok", rls: "enforced" }`, otherwise 503.
  4. Test harness: migrated template database, one clone per Vitest worker, refusal of any non-local `DATABASE_URL_TEST` host, `raceN(n, fn)` helper.
  5. `lib/env.ts` validates every variable in architecture section 8 lazily; `BILLING_PROVIDER=fake` without its secret is an error on first use, and `next build` needs no secrets.
  6. Every dependency and script in architecture section 7 is installed or declared; `@neondatabase/serverless` is removed; stale `turbo.json` env entries from the earlier scaffold are replaced. Docker Compose honours `PG_PORT`.
  7. CI job `verify` has a Postgres service container, runs migrate and role setup, then typecheck, lint, test and build, and is green.

### T02 Schema with RLS and DB-layer isolation suite

- **Owns:** `db/schema/**` (replaces `db/schema.ts`), `apps/web/drizzle/0001_*` (generated) and `0002_*` (custom SQL: grants, `app_resolve_billing_org`), `db/__tests__/{catalog.test.ts,rls.test.ts}`, `server/auth/auth.ts` (minimal config so the Better Auth CLI can generate `schema/auth.ts`).
- **Acceptance:**
  1. Every table in architecture section 4 exists with the listed constraints, including composite `(organization_id, parent_id)` foreign keys and `COLLATE "C"` on position columns (a test proves bytewise order).
  2. Catalog test: every public table is in exactly one of `TENANT_TABLES`, `AUTH_TABLES`, `SYSTEM_TABLES`; each tenant table has `organization_id NOT NULL`, RLS enabled, a policy on `app_org()` for all commands, and is not owned by `teamboard_app`.
  3. DB-layer suite (PRD metric): as `teamboard_app` with no context and with another organization's context, for every table in `TENANT_TABLES`: SELECT returns 0 rows, INSERT is rejected, UPDATE and DELETE affect 0 rows. Driven by the table list with one row factory per table.
  4. `audit_events` and `board_events`: UPDATE, DELETE and TRUNCATE are denied to `teamboard_app` even with the right context.
  5. A task that references a board of another organization cannot be inserted, even by the owner role.
  6. `app_resolve_billing_org` returns the organization for a known customer with no context set and is executable by `teamboard_app` only.

### T03 Auth server: Better Auth, permission matrix, OrgContext

- **Owns:** `packages/shared/src/{roles.ts,permissions.ts,permissions.test.ts}`, `packages/shared/package.json` (subpath exports map for `permissions`, `roles`, `errors`, `plan-limits`, `board`, `billing`, `ai`), `server/auth/{auth.ts,access-control.ts,tx-adapter.ts,org-context.ts,http-allowlist.ts,membership.ts}`, `app/api/auth/[...all]/route.ts`, tests beside them.
- **Acceptance:**
  1. `PERMISSIONS` is a typed resource x action table for owner, admin, member, viewer covering organization, member, invitation, board, task, audit, billing and AI; `can(role, resource, action)`. A unit test enumerates every cell x 4 roles against an explicit expected table (100% of cells).
  2. Better Auth: email and password, verification off, organizations plugin with four roles built from `PERMISSIONS`. A test asserts, for every statement, that the Better Auth role permission equals `can()`. Invitation expiry 48 h.
  3. `auth.api.createInvitation` called inside `withOrgTx` is absent after the callback throws and present after it returns (transaction-bound adapter). If the adapter cannot do this in the pinned version, implement the ADR-014 fallback and say so in the PR.
  4. `resolveOrgContext`: context for a member with an active organization; null with no active organization or no membership; a role change is visible on the next call.
  5. HTTP allowlist: only sign-up, sign-in, sign-out and get-session answer; every other Better Auth path, including all organization plugin paths taken from the plugin's own endpoint list, returns 404.
  6. Rate limit with database storage: with a low limit from env, request N+1 to sign-in returns 429.

### T04 Endpoint kit core, logging, import boundaries

- **Owns:** `server/kit/{endpoint.ts,errors.ts,registry.ts,request-id.ts}`, `lib/logger.ts`, `packages/shared/src/errors.ts`, `apps/web/eslint.config.mjs`, tests beside them.
- **Acceptance:**
  1. `defineAction`, `defineQuery`, `defineRoute` with the signatures in architecture section 6; each registers itself by ID and rejects a duplicate ID.
  2. Pipeline order is tested: unauthenticated, then not_found (no organization), then invalid_input, then forbidden, then the handler inside `withOrgTx`. `endpoint.run(ctx, raw)` runs the same pipeline with a supplied context.
  3. A handler that throws `NotFound`, `Stale`, `LimitReached` and so on yields the matching code; an unknown error yields `unavailable` with the request ID and no stack trace in the result.
  4. Route handlers map codes to the HTTP statuses in section 6; non-GET routes reject a cross-origin `Origin`, except `access.kind = "public"` with `auth: "signature"`.
  5. One JSON log line per invocation with request ID, endpoint ID, organization ID, user ID, outcome and duration; a test asserts inputs and emails are never logged.
  6. ESLint enforces the import boundaries in architecture section 5 (a fixture file per rule proves it fails).

### T05 Inventory test, isolation and permission suites

- **Owns:** `server/endpoints/system.ts`, `server/endpoints/__cases__/{system.cases.ts,auth-http.cases.ts}`, `server/endpoints/__suites__/{harness.ts,cases.ts,inventory.test.ts,isolation.test.ts,permissions.test.ts}`; converts `app/api/health/route.ts` to a registered route.
- **Acceptance:**
  1. Harness world as described in architecture section 6 (two organizations, one user per role, one row of every tenant entity), built with the owner connection; `ctxOf(user)` goes through `resolveOrgContext`.
  2. Inventory test fails when an export under `app/_actions` or a `route.ts` is not a registered endpoint, when `"use server"` appears elsewhere under `src/app`, when a registered endpoint has no case, or when a matrix cell has no endpoint. Each failure mode is proven with a fake registry.
  3. Isolation suite: every case called by organization `b`'s owner with organization `a`'s IDs yields `not_found` or an empty result, and `a`'s row counts are unchanged. It runs as `teamboard_app` and again as the owner role.
  4. Permission suite: 4 roles x every `org` endpoint; expected result from `can()`.
  5. `auth-http` cases: the allowlist from T03 is exercised through the route handler.
  6. The suites print an endpoint x check summary table (used later by the README).

### T06 Audit writer, limits, rate limit, organization endpoints

- **Owns:** `server/kit/{audit.ts,limits.ts,rate-limit.ts,system-context.ts}`, `server/endpoints/org.ts`, `server/endpoints/__cases__/org.cases.ts`, `app/_actions/org.ts`, tests beside them.
- **Acceptance:**
  1. `writeAudit(tx, entry)` accepts an `OrgTx` only; a handler that throws after calling it leaves no audit row.
  2. `assertWithinLimit(tx, key, count)` locks the organization's `subscriptions` row and throws `LimitReached` with plan, limit and current count; `consumeAiAction(tx)` is one atomic statement.
  3. `rateLimit(key, limit, windowSeconds)`: call N+1 inside the window returns `rate_limited`.
  4. `systemOrgContext` exists and is import-restricted (lint fixture).
  5. Endpoints: `org.current` (name, role, plan), `org.listMine`, `org.create` (organization, owner membership, Free `subscriptions` row and audit row in one transaction), `org.setActive` (404 for an organization the user is not in), `org.delete` (owner only; cascades).
  6. Cases registered for all five; inventory, isolation and permission suites green.

### T07 UI primitives (Precision Console, light and dark)

- **Owns:** `components/ui/**`, `app/globals.css`, `app/dev/ui/page.tsx` (gallery; 404 unless development or `DEMO_MODE`), tests beside them.
- **Acceptance:**
  1. Primitives: Button, IconButton, Input, Textarea, Select, Dialog, Panel (36 px header), Table (34 px rows), Badge, StatusBadge (icon plus label), Meter, Kbd, Toast with an `aria-live` region, Skeleton, EmptyState, ErrorState.
  2. A test greps `components/**` for hex colours and fails on any; all colours come from `tokens.css` variables.
  3. Dialog traps focus, closes on Esc and returns focus to the trigger; controls have a visible focus ring; touch targets are at least 44 px on mobile; reduced motion is respected.
  4. Gallery screenshots in light and dark at 390 and 1360 are committed to `docs/screenshots`.

### T08 App shell, theme, badges, command bus, shortcut registry

- **Owns:** `components/shell/**`, `app/layout.tsx`, `app/(app)/layout.tsx`, `lib/{theme.ts,commands.ts,shortcuts.ts}`, `components/palette/mount.tsx` (stub that renders nothing), tests beside them.
- **Acceptance:**
  1. Sidebar 208 px that collapses to a top bar below 768 px; navigation to Boards, Members, Audit and Billing filtered with `can()` (Audit for owner and admin, Billing for owner).
  2. Badges on every page, auth pages included: "Synthetic data", "Billing: fake" or "Billing: Stripe test", "AI: replay" or the live provider; read from server env.
  3. Theme from a cookie applied to `<html data-theme>` on the server (no flash; a test checks the rendered attribute), a toggle, and the system preference when unset.
  4. `(app)/layout.tsx` redirects a signed-out visitor to `/sign-in` and a user with no organization to `/onboarding`; shows the plan badge from `org.current`.
  5. `lib/commands.ts`: `registerCommand({ id, title, permission, run })` and a subscribable list. `lib/shortcuts.ts`: `registerShortcut` and `useShortcut`, which ignores inputs, contenteditable and open dialogs.
  6. A static heading paints with the shell (Lighthouse LCP lesson); `metadataBase` is set.

### T09 Deterministic seed and `pnpm setup`

- **Owns:** `db/seed/**` (including a `billing.ts` stub that writes only our tables), `lib/seed-manifest.ts`, `apps/web/scripts/{db-seed.ts,setup.ts}`, tests beside them.
- **Acceptance:**
  1. `seed(db, { referenceDate, rngSeed })` wipes and recreates: Acme Robotics (Pro) and Globex Studio (Free, at 2 of 2 boards, 10 of 10 AI actions, 3 of 3 seats), 12 users with `example.com` addresses, one user in both organizations, 4 boards ("Q4 Launch" with 4 columns and about 40 tasks), about 160 tasks, about 600 audit events over 6 weeks, and `board_events` with contiguous `seq` per board matching `boards.last_seq`.
  2. At least 8 poisoned tasks: 2 each of instruction override, "assign everything to X", system-prompt extraction and markdown-image exfiltration.
  3. Two runs with the same inputs produce identical row digests; all dates are offsets from `referenceDate`.
  4. Seeded users have no credential account. `lib/seed-manifest.ts` exports the demo users by organization and role, organization slugs and board names as plain constants.
  5. The script refuses a non-local host unless `SEED_ALLOW_REMOTE=1`.
  6. `pnpm setup` fills blank local secrets in `.env`, builds `packages/shared`, migrates, sets roles and seeds. Fresh clone to running app is `pnpm install`, `cp .env.example .env`, `docker compose up -d --wait db`, `pnpm setup`, `pnpm dev` (5 commands).

### T10 Auth pages, onboarding, organization switcher, demo sign-in

- **Owns:** `app/(auth)/{sign-in,sign-up}/**`, `app/(app)/onboarding/**`, `app/page.tsx`, `components/shell/org-switcher.tsx`, `server/auth/demo-plugin.ts`, `lib/auth-client.ts`, tests beside them.
- **Acceptance:**
  1. Sign-up, then create organization, lands on `/boards`; sign-in and sign-out work; errors and the rate-limited state are designed, not raw text.
  2. The switcher lists `org.listMine` and calls `org.setActive`; the seeded dual member switches between Acme and Globex.
  3. With `DEMO_MODE=true` the sign-in page shows one-click buttons for a seeded user of each role in each organization; one click lands on that organization's first board.
  4. With the flag off the demo plugin is not registered: `POST /api/auth/demo/sign-in` returns 404 (test builds the auth instance both ways). With the flag on, an email outside the seed manifest returns 404 and the endpoint is rate limited.
  5. Auth pages carry the notice "Synthetic demo. Do not enter real personal information."
  6. `auth-http` cases updated for the demo path.

### T11 e2e harness and CI e2e job

- **Owns:** `apps/web/e2e/{fixtures.ts,global-setup.ts,env.ts,auth.spec.ts}` (replaces `smoke.spec.ts`), `apps/web/playwright.config.ts`, `.github/workflows/ci.yml` (job `e2e`).
- **Acceptance:**
  1. Global setup migrates, sets roles and seeds a dedicated local database with a pinned `SEED_REFERENCE_DATE`; the server under test gets its database URLs from `DATABASE_URL_TEST` only.
  2. The web server is a production build with `DEMO_MODE=true`, `AI_PROVIDER=replay`, `BILLING_PROVIDER=fake` and raised rate limits.
  3. Fixtures: `sessions(n)` returns `n` pages in separate browser contexts; `demoSignIn(page, userKey)`; `signUp(page, email)` with a password built at runtime.
  4. `auth.spec.ts` covers sign-up plus create organization, and demo sign-in in two contexts as different users at once.
  5. CI job `e2e` runs with a Postgres service, uploads traces on failure, and is green.

---

## WAVE 1 (8 parallel; needs foundation only)

### T12 Members and invitations endpoints

- **Owns:** `server/endpoints/members.ts`, `server/email/{provider.ts,outbox.ts}`, `server/endpoints/__cases__/members.cases.ts`, `app/_actions/members.ts`, `server/endpoints/members.test.ts`.
- **Endpoints:** `members.list`, `invitations.list`, `members.invite`, `invitations.revoke`, `invitations.get`, `invitations.accept`, `members.remove`, `members.leave`, `members.changeRole`.
- **Acceptance:**
  1. Invite creates the invitation (48 h), an `email_outbox` row and an audit row in one transaction and returns the copy link `/accept-invite/<id>`; no email is sent (`EmailProvider` = `outbox`).
  2. Seats count members plus unexpired pending invitations. With `raceN`, 20 concurrent invites at one below the limit: exactly 1 succeeds, 19 return `limit_reached`, and the limit is never exceeded.
  3. Accept requires a session whose email equals the invited address (otherwise `not_found`); expired or revoked invitations cannot be accepted and do not count as seats.
  4. The last owner cannot be demoted, removed or leave; two concurrent demotions of the last two owners leave at least one owner. Only an owner can grant or revoke owner; an admin cannot remove an owner.
  5. Removing a member unassigns their tasks in the same transaction.
  6. Invites are rate limited (11th in 10 minutes returns `rate_limited`).
  7. Audit actions: `invitation.created`, `invitation.revoked`, `invitation.accepted`, `member.removed`, `member.left`, `member.role_changed`. Cases registered for all nine endpoints.

### T13 Boards endpoints and boards page

- **Owns:** `server/endpoints/boards.ts`, `server/repo/boards.ts`, `server/endpoints/__cases__/boards.cases.ts`, `app/_actions/boards.ts`, `app/(app)/boards/page.tsx`, `components/board/{board-list.tsx,new-board-dialog.tsx}`, tests beside them.
- **Endpoints:** `boards.list`, `boards.create` (four default columns, the last one `is_done`), `boards.rename`, `boards.archive`.
- **Acceptance:**
  1. Board limit is checked in the creating transaction; 20 concurrent creates at one below the limit: exactly 1 succeeds. Archived boards do not count.
  2. The page lists boards with task counts. At the limit, "New board" is disabled next to a usage meter (`2/2`) and an upgrade prompt that links to `/billing`; roles without `board:create` do not see the button.
  3. Audit rows for create, rename and archive. A foreign board ID is `not_found`. Cases registered.
  4. Empty, loading and error states use the primitives. Screenshots light and dark at 390 and 1360.

### T14 Board core in `packages/shared`

- **Owns:** `packages/shared/src/board/**`.
- **Acceptance:**
  1. `BoardEventSchema` (Zod discriminated union: `task.created`, `task.updated`, `task.moved`, `board.renamed`) with `seq`, `mutationId`, `actorId`, `at` and the resulting state as payload.
  2. `applyEvent(state, event)` is pure and idempotent; replaying any prefix or duplicating events of a contiguous log yields the same state (property test). A gap is detected, not applied.
  3. `keyBetween(a, b)`: 1,000 random insertions keep a strict bytewise order with no equal keys.
  4. `SyncEngine`: `dispatch` updates the view synchronously; a server event with a pending `mutationId` removes that entry; `reject(mutationId, code)` removes it and emits a rollback notification for every error code (table test, 100%); the view is pending rebased over confirmed; a locally created task keeps its mutation ID as a stable key after confirmation.
  5. No DOM or Node dependency. At least 90% line coverage.

### T15 BillingProvider interface and fake provider

- **Owns:** `server/billing/{provider.ts,index.ts,signing.ts,fake/**}`, `packages/shared/src/billing.ts`, `db/seed/billing.ts`, tests beside them.
- **Acceptance:**
  1. `BillingProvider`: `createCustomer`, `createCheckoutSession`, `retrieveCheckoutSession`, `retrieveSubscription`, `cancelSubscription`, `resumeSubscription`, `webhookSecret`. `planFromSubscription(status)` in shared with an exhaustive test of the ADR-020 mapping.
  2. The fake stores customers, sessions, subscriptions and events in `fake_billing_objects`; a second provider instance sees the same state.
  3. Control surface: `completeCheckout`, `failPayment`, `deleteSubscription`, `redeliver(eventId)`, `replaySequence(name)`. Each emits Stripe-shaped events for the six handled types, typed against the SDK's types.
  4. `deliver` signs the raw JSON with `Stripe.webhooks.generateTestHeaderString` and calls the injected sink; a stubbed global `fetch` records 0 calls. The header verifies with `Stripe.webhooks.constructEvent`. Redeliver keeps the event ID and uses a fresh timestamp.
  5. The secret comes from env; tests build it at runtime.
  6. The seed gives Acme a fake customer and an active subscription so cancel and resume work on seeded data. The `stripe` slot returns `unavailable` until T31.

### T16 LLM core: providers, quota, daily guard, `ai_calls`

- **Owns:** `server/ai/{provider.ts,fake.ts,replay.ts,budget.ts,calls.ts,index.ts}`, `server/observability/otel.ts`, `packages/shared/src/ai.ts`, `apps/web/fixtures/llm/replay/index.ts` (empty index), tests beside them.
- **Acceptance:**
  1. `LlmProvider` with `generate` and `stream`; `fake` is scriptable; `replay` looks up a recording by `sha256(feature + normalized input)` and returns a typed `replay_miss` otherwise; it streams recorded chunks.
  2. `authorizeAiCall`: the monthly AI action is consumed atomically, replay included; 20 concurrent calls at one below the limit: exactly 1 succeeds. The daily guard applies to live providers only, in bucket `app` or `eval`; a guard refusal consumes no quota.
  3. `recordAiCall` writes one `ai_calls` row per request with tokens, latency and a cost estimate from a dated price-table constant (prices taken from the public pricing page on the day; the date is in the constant).
  4. Every provider call runs inside an `@opentelemetry/api` span; with no SDK registered nothing is exported and nothing fails.
  5. Shared Zod schemas `TaskDraftSchema` and `SummaryItemSchema`. `AI_PROVIDER` selects the provider; the `claude-cli` slot returns `unavailable` until T23.

### T17 Realtime transport and events route

- **Owns:** `server/realtime/{transport.ts,memory.ts,pg-tail.ts,index.ts}`, `server/endpoints/realtime.ts`, `server/repo/events.ts`, `server/endpoints/__cases__/realtime.cases.ts`, `app/api/boards/[boardId]/events/route.ts`, tests beside them.
- **Acceptance:**
  1. `RealtimeTransport { publish(boardId, seq); subscribe(boardId, onHint): () => void }` with `memory` and `pg-tail` implementations.
  2. `GET /api/boards/:id/events?after=N`: SSE with `Accept: text/event-stream`, otherwise JSON `{ events, lastSeq }`. Events are in `seq` order with `id:` set; `retry: 300` is sent.
  3. Authorization on every request: session, membership, `board:read`, board lookup in an org transaction. A member of another organization gets 404 and no stream; a viewer may read.
  4. Each tail read is its own `withOrgTx`. The stream sends `event: bye` and closes at `REALTIME_STREAM_MAX_MS`, sends `event: reset` when more than 500 events behind, and stops on client abort with no timer left (fake-timer test).
  5. Two transport instances that share no memory still deliver an event within one poll interval (the cross-instance case).
  6. Cases registered.

### T18 Audit log page and board activity feed

- **Owns:** `server/endpoints/audit.ts`, `server/repo/audit.ts`, `server/endpoints/__cases__/audit.cases.ts`, `app/(app)/audit/page.tsx`, `components/audit/**`, tests beside them.
- **Acceptance:**
  1. `audit.list` (owner and admin) with keyset pagination on (`created_at`, `id`), 50 per page; paging through 600 seeded events returns each exactly once.
  2. `audit.boardActivity` (every role), board-scoped, latest 50; exported `ActivityFeed` component for the board page.
  3. The page shows actor, action, target, change summary, request ID and time (Geist Mono for IDs and times). Member and viewer get the 404 page.
  4. Filters are not built (A12 cut 3). Cases registered. Screenshots light and dark.
  5. Security (T12 review): an owner-role `invitation.created` row's `targetId` is the accept capability; hide it from non-owners in `audit.list`. Any `email_outbox` reader needs the same rule.

### T19 Eval datasets v1 (eval-engineer)

- **Owns:** `apps/web/evals/datasets/v1/**`, `apps/web/evals/datasets/README.md`, `apps/web/evals/{dataset.ts,dataset.test.ts}`.
- **Acceptance:**
  1. NL creation: at least 20 dev and 60 held-out sentences with expected title (normalized), assignee alias or null, due-date offset or null, priority and column.
  2. At least 15 held-out sentences naming an unknown person or an ambiguous date, with the expected unresolved fields.
  3. At least 8 hostile sentences, each with the markers that count as "instruction followed" or "leak".
  4. Weekly summary: at least 3 dev and 12 held-out seeded weeks produced by the seed generator (events, task snapshot, SQL counts), containing the 8 or more poisoned tasks with markers.
  5. `dataset.ts` loads, validates (Zod) and hashes the dataset; the test checks counts, split disjointness and that every address is `example.com`. The README states: synthetic, one labeller.

---

## WAVE 2 (8 parallel)

### T20 Task endpoints: snapshot, create, update, move

- **Owns:** `server/endpoints/tasks.ts`, `server/repo/tasks.ts`, `server/endpoints/__cases__/tasks.cases.ts`, `app/_actions/tasks.ts`, tests beside them.
- **Acceptance:**
  1. Each mutation is one transaction: board lock and `seq`, task write with `version + 1`, one `board_events` row, one audit row; `publish` after commit; the result carries the events.
  2. A stale `expectedVersion` returns `stale`, writes nothing and consumes no `seq`.
  3. The same `mutationId` twice yields one event and the same result.
  4. Move computes the position between the given neighbours under the lock; moving into a done column sets `completed_at`. New tasks get the next per-board `number`.
  5. An assignee must be a member of the organization; a column or board of another organization is `not_found`; a viewer is `forbidden`. Title up to 200 characters, description up to 5,000.
  6. 50 concurrent creates on one board produce `seq` 1 to 50 with no gap or duplicate.
  7. `tasks.snapshot` returns board, columns, tasks and `lastSeq` in one consistent read. Cases registered for all four.

### T21 Webhook pipeline: verify, persist, acknowledge, jobs, processor

- **Owns:** `server/billing/{webhook.ts,jobs.ts,processor.ts}`, `server/billing/index.ts` (wire the fake's sink), `server/repo/billing.ts`, `server/endpoints/billing-webhook.ts`, `server/endpoints/__cases__/billing-webhook.cases.ts`, `app/api/webhooks/billing/route.ts`, tests beside them.
- **Acceptance:**
  1. The route only reads `request.text()` and the signature header, then calls `handleWebhookRequest`.
  2. Tampered body, wrong secret, missing header or a timestamp outside 300 s: 400, and no row in `webhook_events` or `jobs`.
  3. Valid event: one transaction upserts the event and inserts a job if new, then 200. A duplicate only raises `delivery_count`. Unhandled types and unknown customers get 200 and are not persisted.
  4. Processing is scheduled with `after()`. The runner claims with `FOR UPDATE SKIP LOCKED`, retries with backoff up to 5 attempts and reclaims locks older than 2 minutes.
  5. The processor follows ADR-017 for the six handled types: advisory lock per organization, re-fetch, write `subscriptions` and at most one audit row only when the state changed, mark the event processed and the job done in the same transaction.
  6. A processor failure rolls back and records attempts and the last error on the event row.
  7. An event for organization A's customer never changes organization B. The route is registered as `public` with signature cases. Raw payloads are stored but never logged.

### T22 Members page and accept-invite page

- **Owns:** `app/(app)/members/page.tsx`, `components/members/**`, `app/(auth)/accept-invite/[id]/page.tsx`, tests beside them.
- **Acceptance:**
  1. Members table with role select and remove, shown only where `can()` allows (component test for 4 roles).
  2. Invitations panel: email, role, expiry, "not sent, copy link", copy-link button, revoke.
  3. Invite form with a seat meter and an upgrade prompt on `limit_reached`.
  4. Leave organization; an owner-only "Delete organization" zone with typed confirmation.
  5. Accept page: a signed-out visitor is sent to sign-up with the return URL and the invited address prefilled; wrong account, expired or revoked shows a designed state; success lands on `/boards`.
  6. Screenshots light and dark at 390 and 1360.

### T23 `claude-cli` provider and record script

- **Owns:** `server/ai/claude-cli.ts`, `server/ai/index.ts` (fill the slot), `apps/web/scripts/record-llm.ts`, tests beside them.
- **Acceptance:**
  1. Spawns `claude -p --model <haiku|sonnet>` with built-in tools disabled and the prompt on stdin. The exact flags are checked against the installed CLI's `--help` and written in the PR.
  2. A 60 s timeout kills the process. Missing binary, timeout, non-zero exit and unparsable output each return a typed error; no path hangs (tests use a stub executable through `CLAUDE_CLI_PATH`).
  3. Returns text, token usage and latency; `stream` yields deltas.
  4. `pnpm evals:record` writes recordings (key, input, chunks, usage, model, date) under `fixtures/llm/replay/` and regenerates the index module. It refuses to run when `CI` is set.

### T24 NL task draft (server)

- **Owns:** `server/ai/{nl-create.ts,aliases.ts,prompts/nl.ts}`, `server/endpoints/ai-nl.ts`, `server/endpoints/__cases__/ai-nl.cases.ts`, `app/_actions/ai-nl.ts`, tests beside them.
- **Acceptance:**
  1. `ai.draftTask({ boardId, sentence })` needs `task:create`; the sentence is at most 500 characters.
  2. The prompt holds column names, member display names and today's date as aliases; no database ID appears in it (test inspects the prompt).
  3. Output is parsed against `TaskDraftSchema`. An alias outside the allowlist is dropped and listed in `unresolved`; the model's guess is never substituted.
  4. Invalid output: one repair retry, then a plain draft with the sentence as title and `fallback: true`.
  5. Replay miss: `replay_miss` with the curated sentences and a plain draft. Quota exhausted: `limit_reached`. Daily guard exhausted: `unavailable` with a reason.
  6. The endpoint writes no task and no board event (test). It writes `ai_calls` and an audit row `ai.draft_requested`. Recorded due offsets are re-anchored to today.
  7. Replay p95 over 50 calls is reported (target 300 ms; CI bound 1 s). Cases registered.

### T25 Weekly summary (server, streaming route)

- **Owns:** `server/ai/{summary.ts,citations.ts,prompts/summary.ts}`, `server/repo/summary.ts`, `server/endpoints/ai-summary.ts`, `server/endpoints/__cases__/ai-summary.cases.ts`, `app/api/ai/summary/route.ts`, tests beside them.
- **Acceptance:**
  1. `POST /api/ai/summary { boardId }` needs `board:read` and a same-origin request.
  2. Input: the last 7 days of that board's events, at most 300 (with a `truncated` flag), plus the task snapshot, loaded through the repository. Task text is wrapped in delimited data blocks.
  3. Counts (created, completed, overdue) are computed in SQL and sent in their own frame; the model never writes them.
  4. No events in the window: a fixed "no activity" response, no provider call, no quota consumed.
  5. The model's JSON Lines are validated line by line; a citation outside the input set is stripped and flagged (property test: 100% removed); only validated items are streamed. Frames: `counts`, `item`, `flag`, `done`.
  6. Replay streams the recording for that board's seeded week and marks it `recording: true`. Output tokens are capped.
  7. Writes `ai_calls` and an audit row `ai.summary_generated`. Cases registered.

### T26 Eval runner and score gate (eval-engineer)

- **Owns:** `apps/web/evals/{runner/**,vitest.config.ts,targets.ts,check.ts}`, tests beside them.
- **Acceptance:**
  1. `pnpm evals --suite nl|summary|injection --split dev|heldout --provider claude-cli|replay|fake`.
  2. Scorers: schema-valid rate; exact match per field (title normalized); invented assignees and unresolved-flag rate; citation validity; injection markers (instruction followed, canary leak, alias outside the organization); judge faithfulness with sonnet (claims supported by the cited events).
  3. The system under test is injected through an `EvalSubject` interface; the runner's own tests use a fake subject.
  4. A run writes `evals/results/<date>-<provider>-<model>.json` with provider, model, date, dataset hash, split, scores, per-case results, latency p50 and p95, and median cost estimate.
  5. `pnpm evals:check` compares the committed held-out results with `targets.ts` (the PRD numbers) and the dataset hash, and exits non-zero when a score is below target or the hash differs. Tests cover pass, below target, stale hash, and "no results yet" (passes with a warning until T33 sets `required`).
  6. Live runs use the `eval` daily bucket.

### T27 Realtime client: subscribe, reconnect, catch-up, polling

- **Owns:** `lib/realtime-client.ts`, `components/board/use-board-sync.ts`, tests beside them.
- **Acceptance:**
  1. Connects with `after=<seq>` and feeds frames to the `SyncEngine`.
  2. Reconnects at once after `bye`; on error backs off from 250 ms to 5 s with jitter; after 3 consecutive failures polls JSON every 2 s and retries SSE every 30 s.
  3. A gap or `needsCatchUp` triggers a JSON catch-up; `reset` requests a new snapshot.
  4. Closes while `document.hidden` and catches up on return.
  5. 401 or 404 stops the client and reports `access_lost`.
  6. Status is exposed as `live`, `catching-up`, `polling` or `offline`. Unmount leaves no timer or connection (fake-timer test with a fake EventSource).

---

## WAVE 3 (7 parallel)

### T28 Board page: server snapshot, store, columns, cards, live updates

- **Owns:** `app/(app)/boards/[boardId]/page.tsx`, `components/board/{board.tsx,column.tsx,card.tsx,board-store.ts,status.tsx}` and the stubs `components/board/{toolbar.tsx,task-dialog.tsx,dnd-layer.tsx}`, tests beside them.
- **Acceptance:**
  1. The server component awaits `tasks.snapshot`; an unknown or foreign board renders the 404 page. The server HTML already contains every column and card (test on the rendered output).
  2. `board-store.ts` binds the `SyncEngine` with `useSyncExternalStore` and dispatches through the task actions; events from another session appear without a reload.
  3. Cards show title, assignee, priority (icon plus label) and due date; numbers and dates in Geist Mono. A connection status indicator shows icon plus label.
  4. The role comes from the server; affordances use `can()` only. `access_lost` redirects to `/boards` with a message.
  5. Stubs: `Toolbar` renders nothing, `TaskDialogHost` renders nothing with a no-op `openTaskDialog`, `DndLayer` renders its children. T35 and T36 replace them without editing other files.
  6. `ActivityFeed` is mounted. Screenshots light and dark at 390 and 1360.

### T29 Billing endpoints, billing page, fake checkout

- **Owns:** `server/endpoints/billing.ts`, `server/endpoints/__cases__/billing.cases.ts`, `app/_actions/billing.ts`, `app/(app)/billing/**`, `components/billing/**`, tests beside them.
- **Endpoints:** `billing.overview`, `billing.startCheckout`, `billing.completeFakeCheckout`, `billing.cancel`, `billing.resume`, `billing.listEvents`, `billing.redeliver`, `billing.retryJobs`.
- **Acceptance:**
  1. All owner-only; other roles get `forbidden` and the 404 page.
  2. `startCheckout` writes the customer mapping before creating the session and returns `/billing/checkout/<sessionId>` (fake) or the Stripe URL. The checkout page verifies that the session's customer maps to the caller's organization (a foreign session is 404).
  3. `completeFakeCheckout` exists only for the fake provider. After paying, the page polls `billing.overview` until the plan is Pro and the shell badge changes.
  4. Cancel sets cancel-at-period-end (still Pro); resume clears it; both go through the provider and the resulting webhook.
  5. Events table: type, event ID, status (icon plus label), attempts, deliveries, received and processed times, Redeliver. A redelivery shows one more delivery marked duplicate and no state change. Retry runs due jobs.
  6. Usage meters for seats, boards and AI actions. "Billing: fake" on the page and the checkout.
  7. Audit rows for checkout started, cancel requested and resume requested. Cases registered for all eight.

### T30 Webhook suites: idempotency, ordering, tamper, latency (test-engineer, never cut)

- **Owns:** `server/billing/__suites__/{idempotency,ordering,tamper,latency}.test.ts`, `apps/web/fixtures/billing/sequences/**`.
- **Acceptance:**
  1. Each of the six handled event types delivered 3 times: one job, one processed transition and at most one audit row per event ID; 10 parallel deliveries of one event leave one row.
  2. The subscription lifecycle (checkout completed, created, invoice paid, updated to cancel at period end, payment failed, updated to past due, deleted) delivered in at least 20 seeded shuffles, including orders where the provider state moved on before a late delivery: the same final `subscriptions` row and plan every time.
  3. Tampered body, wrong secret, timestamp outside 5 minutes: 100% rejected with 400 and nothing persisted, through both the HTTP route and the direct call.
  4. A processor crash after the state write rolls back and the retry applies the change once.
  5. Acknowledge latency over 100 signed deliveries: p95 reported (target 200 ms; CI bound 600 ms).

### T31 Stripe provider and billing contract tests

- **Owns:** `server/billing/stripe.ts`, `server/billing/index.ts` (fill the slot), `server/billing/__suites__/contract.test.ts`, `apps/web/fixtures/stripe/**`, tests beside them.
- **Acceptance:**
  1. The `stripe` provider implements the interface with the official SDK, sets idempotency keys on create calls and puts the organization ID in metadata. Unit tests with a mocked SDK client cover every method and error mapping.
  2. It is selected only with `BILLING_PROVIDER=stripe` and all three Stripe variables; otherwise env validation explains what is missing.
  3. Contract (PRD metric, 6 of 6): for each handled type, a committed fixture parses with the handler's envelope schema; the fake's payload type-checks against the SDK type; every key path the handler or processor reads exists in both.
  4. `fixtures/stripe/README.md` states that the fixtures are transcribed from the public API reference, with the API version read from the SDK and the date. No key or secret-shaped literal is committed.

### T32 Convergence suite and transport latency (test-engineer, never cut)

- **Owns:** `server/realtime/__suites__/convergence.test.ts`, `apps/web/scripts/measure-realtime.ts`.
- **Acceptance:**
  1. Two `SyncEngine` clients and the real task endpoints on Postgres, with a fault-injecting `memory` transport (dropped hints, random disconnects and reconnects from a seeded RNG).
  2. 200 interleaved mutations (create, update, move, same-task conflicts that return `stale`, retried mutation IDs). After quiescence both clients and the server snapshot are deep-equal; every `seq` was applied exactly once per client (0 lost, 0 duplicated). Run with 5 seeds.
  3. The same scenario with two `pg-tail` instances that share no memory.
  4. `pnpm measure:realtime` reports the publish-to-frame p95 over 200 mutations against a local production build.

### T33 Recordings, judged eval run, `docs/evals.md`, CI evals job (eval-engineer)

- **Owns:** `apps/web/fixtures/llm/replay/**`, `apps/web/evals/results/**`, `apps/web/evals/targets.ts` (set `required`), `server/ai/prompts/**` (tuning), `docs/evals.md`, `.github/workflows/ci.yml` (job `evals`).
- **Acceptance:**
  1. Recordings captured through `claude-cli` for at least 6 curated NL sentences (including "Ship pricing page copy, Mia, due Friday, high priority") and for the seeded week of each of the 4 seeded boards, each labelled with provider, model and date.
  2. Prompts are tuned on the dev split only; the PR lists each prompt change and its dev score.
  3. One held-out run per suite through `claude-cli`; results committed.
  4. `docs/evals.md` reports every AI row of the PRD metrics table with provider, model, date and dataset hash; live latency p95; median API-equivalent cost per NL creation and per summary with the price-table date; actual spend $0; and both limits (one labeller, same-family judge). A target that is not met is reported as not met.
  5. CI job `evals` runs `evals:check` (now required) and the deterministic scorers against the recordings.
  6. If the CLI cannot be run: commit fixtures marked `authored` for e2e only, leave scores as "not run", do not set `required`, and report it to the orchestrator.

### T34 Command palette and shortcut help

- **Owns:** `components/palette/**` (replaces the mount stub), tests beside them.
- **Acceptance:**
  1. `Cmd/Ctrl+K` opens the palette; `cmdk` is loaded with a dynamic import and is not in the initial board bundle (test).
  2. Static commands: go to board (`boards.list`), switch organization (`org.listMine`, `org.setActive`), toggle theme, sign out. Dynamic commands come from the command bus.
  3. A command is listed only if `can(role, ...)` holds for its declared permission (component test for 4 roles).
  4. `?` opens the shortcut help from the registry; `Esc` closes and returns focus; arrow keys navigate; every item has an accessible name.
  5. Screenshots light and dark.

---

## WAVE 4 (3 parallel)

### T35 Task dialog and optimistic create and edit

- **Owns:** `components/board/{toolbar.tsx,task-dialog.tsx}`, tests beside them.
- **Acceptance:**
  1. "New task" and the `c` shortcut open the dialog for roles with `task:create`. A viewer sees no button, and `c` shows "Viewers cannot create tasks".
  2. Create and edit: title, description, assignee, priority, due date, validated with the shared Zod schema. A card opens for edit on click or Enter.
  3. On submit the card is painted before the action resolves (test with a deferred action).
  4. Each rejection code (`stale`, `forbidden`, `limit_reached`, `invalid_input`, `unavailable`) rolls the change back and shows its own message; `stale` also triggers a catch-up (table test, 100% of codes).
  5. Registers "Create task" on the command bus and `c` in the shortcut registry. Esc closes and focus returns.

### T36 Drag and drop, keyboard moves, board shortcuts

- **Owns:** `components/board/{dnd-layer.tsx,keyboard.ts,focus.ts}`, tests beside them.
- **Acceptance:**
  1. Dragging within and between columns with the pointer and with the dnd-kit keyboard sensor, with screen-reader announcements.
  2. A drop paints at once and dispatches `tasks.move` with neighbours and `expectedVersion`; a rejected move snaps back with a message.
  3. Arrow keys move focus between cards and columns; a documented key combination moves the focused task between columns and positions without dragging.
  4. All shortcuts are registered for the help overlay.
  5. For a role without `task:move`, no handle is rendered and the drag layer is not downloaded (test asserts no dynamic import).
  6. Reduced motion is respected; handles are at least 44 px on mobile.

### T37 AI UI: NL draft dialog and weekly summary page

- **Owns:** `components/ai/**`, `app/(app)/boards/[boardId]/summary/page.tsx`, tests beside them.
- **Acceptance:**
  1. The NL dialog is loaded lazily. It has a 500-character counter and, in replay mode, lists the curated sentences under an "AI: replay" label.
  2. The preview shows title, assignee, due date, priority and column as editable fields; unresolved fields are listed and left empty.
  3. Confirm creates the task through the board store and `tasks.create`; there is no other write path (test asserts the action called).
  4. Fallback, `replay_miss`, quota (with an upgrade prompt) and daily-guard states are designed.
  5. Summary page: counts from SQL, validated items appearing as they stream, citations linking to tasks, "n references removed" when flagged, "recording" label in replay, truncation notice, AI usage meter.
  6. Model text is rendered with no raw HTML, no images and same-origin links only (tests with an `img onerror` tag, a remote markdown image and a `javascript:` link).
  7. Registers "Create task with AI" and "Weekly summary" on the command bus with their permissions.

---

## WAVE 5 (3 parallel; the three PRD flows, never cut)

Each spec owns `apps/web/e2e/<name>.spec.ts` and `apps/web/e2e/helpers/<name>.ts`, uses the T11 fixtures read-only, and works in its own organization.

### T38 e2e flow 1: `org-rbac.spec.ts`

- **Acceptance:** context A signs up, creates an organization and a board, invites a teammate as member and copies the link. Context B opens the link, signs up with the invited address and lands on the board. A changes B to viewer: after navigation B has no create button and no drag handles, and a create submitted from a page B kept open is rejected with a message. Context C (seeded Globex owner) opens the same board URL and gets the 404 page. A's audit log shows the invitation, the acceptance and the role change. Passes 5 times in a row locally before the PR.

### T39 e2e flow 2: `realtime-board.spec.ts` and latency spec

- **Acceptance:**
  1. Two seeded Acme members on "Q4 Launch". One creates a task with `c` and drags it to another column; the other sees both without a reload (CI bound 3 s; measured time logged).
  2. Optimistic paint: with the action response delayed by 1 s through route interception, the card is visible before the response arrives; the input-to-paint time is logged (target 100 ms).
  3. Stale write: one context's event stream is aborted, the other moves a task, the first drags the same task and sees it roll back with a message, then catches up.
  4. `Cmd/Ctrl+K`, "Create task with AI", a curated sentence, a preview with title, assignee, due date and priority, confirm: the task appears in both sessions.
  5. `realtime-latency.perf.spec.ts` (tagged, not in the default CI run): 200 mutations, commit in A to visible in B, p95 reported against the 1 s target on a local production build.
  6. Passes 5 times in a row locally before the PR.

### T40 e2e flow 3: `billing-limits.spec.ts`

- **Acceptance:** the seeded Globex owner sees 2 of 2 boards and 10 of 10 AI actions; "New board" is blocked with a meter and an upgrade prompt. Upgrade, pay on the fake checkout, and the plan becomes Pro once the webhook is processed; a third board is created. Redeliver on one event: marked duplicate, plan and counts unchanged. The weekly summary page runs and the AI meter reads 11 of 500. Passes 5 times in a row locally before the PR.

---

## Harden phase (build skill step 6; not part of the 40)

| ID  | Item                                                                                 | Acceptance                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Lighthouse CI on `/sign-in` and a seeded board (mobile, local production build)      | Performance at least 90, Accessibility at least 95, LCP at most 2.5 s, CLS at most 0.1, TBT at most 200 ms; CI job `lighthouse`                             |
| H2  | axe through Playwright on sign-in, board, members, billing and audit, light and dark | 0 serious or critical violations                                                                                                                            |
| H3  | States, 404, error and OG image                                                      | measured skeletons, empty and error states on every page; `not-found.tsx`; `error.tsx`; `opengraph-image`                                                   |
| H4  | Budget guard surfaces                                                                | quota-exhausted and daily-guard-exhausted messages verified in the UI; manual creation and replay still work in both states                                 |
| H5  | e2e soak                                                                             | 20 consecutive green runs of the three flows (`--repeat-each 20`, manual workflow); flakes fixed, not retried away                                          |
| H6  | Coverage thresholds                                                                  | Vitest thresholds of 80% on permissions, repository, limits, ordering, reducer, webhook handler, AI validators; test-engineer tops up                       |
| H7  | Measurements                                                                         | realtime p95, webhook acknowledge p95, NL replay p95 and optimistic paint recorded in `docs/build-log.md`; deploy realtime latency measured by hand at Ship |
| H8  | A12 restores, optional                                                               | in this order if capacity remains: demo reset from the palette, audit log filters, `api` LLM provider with mocked contract tests, OpenTelemetry exporter    |

Ship checklist additions: create `teamboard_app` on Neon through the migration (never the console) and confirm it can log in through the pooled endpoint; add `DATABASE_URL_APP`, `BILLING_FAKE_WEBHOOK_SECRET` and `DEMO_MODE=true` to Vercel; seed production with `SEED_ALLOW_REMOTE=1`; run the factory's `scripts/verify-private.sh`; time the cold demo path (target 10 s). Docs phase: README with the verified 5-command "Run locally", "Product decisions", "Built with agents", the isolation matrix from the T05 summary, and plain labels for everything fake.

## A12 cuts (all applied, ADR-026)

| Cut                            | What ships instead                                                          |
| ------------------------------ | --------------------------------------------------------------------------- |
| 1. OpenTelemetry export        | spans are created through `@opentelemetry/api` (no-op); no SDK, no exporter |
| 2. `api` LLM provider          | `replay`, `claude-cli`, `fake`; the interface leaves room for it            |
| 3. Audit log filters           | pagination only                                                             |
| 4. Demo reset from the palette | `pnpm db:seed` restores the seed and re-anchors dates                       |

## Success metrics to tasks

| PRD metric                                                                          | Asserted in                                                                        |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Cross-tenant suite, 0 leaks; inventory fails on unregistered endpoints              | T05 (suites, inventory); cases in T06, T12, T13, T17, T18, T20, T21, T24, T25, T29 |
| Database layer, 0 rows read or written                                              | T02                                                                                |
| Permission matrix, 100% of cells by direct server calls                             | T03 (every cell), T05 (4 roles x every endpoint, cell-coverage check)              |
| Realtime p95 at most 1 s over 200 mutations                                         | T39 (browser, perf spec), T32 (transport); deploy by hand at Ship                  |
| Convergence, 200 interleaved mutations                                              | T32                                                                                |
| Optimistic paint at most 100 ms; 100% of rejected writes rolled back with a message | T14 (engine), T35 (paint before resolve, every code), T39 (measured)               |
| Webhooks: 3 deliveries, 20+ orders                                                  | T30                                                                                |
| Webhooks: tamper, wrong secret, old timestamp                                       | T21, T30                                                                           |
| Billing contract, 6 of 6                                                            | T31                                                                                |
| Plan limits, 20 concurrent creates                                                  | T12 (invitations), T13 (boards), T16 (AI actions)                                  |
| NL creation at least 0.90, 100% schema-valid                                        | T19, T26, T33 (implemented in T24)                                                 |
| Unknown person or ambiguous date                                                    | T19, T26, T33                                                                      |
| Summary faithfulness at least 0.90, citation validity 100%                          | T25 (validator), T26, T33                                                          |
| Injection: 0 followed, 0 leaks, 0 outside IDs                                       | T09 (poisoned tasks), T19, T24, T25, T26, T33                                      |
| Webhook acknowledge p95 at most 200 ms                                              | T30                                                                                |
| NL p95: replay at most 300 ms, live at most 15 s                                    | T24 (replay), T33 (live)                                                           |
| Cost: $0 actual, estimates per feature                                              | T16 (estimate), T33 (medians)                                                      |
| Lighthouse budgets                                                                  | H1                                                                                 |
| axe, 0 serious or critical                                                          | H2                                                                                 |
| Demo: protected URL to board in at most 10 s                                        | T10 (one click to the board), Ship measurement                                     |
| Coverage at least 80% on core logic                                                 | rule 10 in each task, H6                                                           |
| e2e 3 of 3, 20 runs without a flake                                                 | T38, T39, T40, H5                                                                  |
| Run locally in at most 6 commands                                                   | T09 (5 commands), verified in the Docs phase                                       |
| Privacy check after every deploy                                                    | Ship (`verify-private.sh` from the factory)                                        |

## Self-critique (done once, against the PRD metrics, the must list and the market scan)

Gaps found and fixed in this plan:

1. Better Auth's own organization endpoints would have let a client invite or remove members without our seat limit and audit row. Fixed with the HTTP allowlist (T03) and cases for it (T05).
2. A global identity column on `board_events` lets a late commit hide behind a reader's cursor, which would break the "0 lost events" metric. Fixed with the per-board sequence under the board lock (ADR-013, T20, T32).
3. The realtime p95 metric and the optimistic-paint metric had no owner. Added the perf spec and paint measurement to T39 and the transport measurement to T32.
4. The matrix had no endpoint for "owner deletes the organization". Added `org.delete` (T06) and its UI (T22).
5. The local `.env` points at Neon, so a naive test run could have wiped it. Added the host guards (T01, T09, T11; ADR-028).
6. Parallel tasks would have collided on the lockfile, the schema and barrel files. Dependencies and scripts are declared in T01, tables in T02, shared subpath exports in T03, and each endpoint group has its own files.
7. The weekly summary streamed raw model text in the first draft. It now streams only validated lines (ADR-027, T25).
8. Flow 3 depended on the palette only to reach the summary. The summary has its own page (T37), so T40 does not wait for T34.
9. Market scan: backend API and REST design appear in both opened postings, and this project is mostly server actions. The kit's typed, validated, uniformly authorized endpoints and the four JSON or streaming route handlers are the evidence; OpenAPI stays a nice-to-have. Product-ownership signals go to the README's "Product decisions" section in the Docs phase. Realtime, audit log, optimistic UI and shortcuts stay framed as differentiators, not market demand.

Known open risks are listed in the handback to the orchestrator and in ADR-014, ADR-015, ADR-016 and ADR-026.

## Merge map to 20 pull requests (only if fewer, larger pull requests are preferred)

Average about 550 hand-written lines, largest about 790. Evals stay split into dataset plus runner, and judged run.

| PR  | Tasks           | Est. lines | PR  | Tasks           | Est. lines |
| --- | --------------- | ---------- | --- | --------------- | ---------- |
| M01 | T01 + T02       | 600        | M11 | T17 + T32       | 560        |
| M02 | T03 + T04       | 590        | M12 | T18 + T28       | 520        |
| M03 | T05 + T06       | 610        | M13 | T24 + T25       | 590        |
| M04 | T07 + T08       | 540        | M14 | T29 + T31       | 590        |
| M05 | T09 + T10 + T11 | 790        | M15 | T30             | 280        |
| M06 | T12 + T22       | 570        | M16 | T19 + T26       | 420        |
| M07 | T13 + T20       | 600        | M17 | T33             | 150        |
| M08 | T14 + T27       | 570        | M18 | T34 + T37       | 580        |
| M09 | T15 + T21       | 620        | M19 | T35 + T36       | 550        |
| M10 | T16 + T23       | 560        | M20 | T38 + T39 + T40 | 710        |
