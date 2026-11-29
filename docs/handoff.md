# Implementer handoff (APIs on main)

Read this with CLAUDE.md, docs/architecture.md and your task in docs/plan.md. Kept current by the orchestrator after each merge.

## Process rules (every PR)

- One PR per group ID (see the ledger in docs/build-log.md). Branch `task/<group>-<slug>`; PR title ends `(<group>: Txx+Tyy)`. Before starting: `git ls-remote origin <branch>` and `gh pr list --state all --search <group>`; resume an existing one, never open a second PR.
- Commit and push WIP early and often. Gate: `pnpm typecheck && pnpm lint && pnpm test && pnpm build` green locally, then `gh pr checks <n> --watch` green.
- DB tests use YOUR OWN local Postgres: `PG_PORT=<your port> docker compose -p <your project> up -d --wait db`, then `DATABASE_URL_TEST=postgres://teamboard:teamboard@localhost:<port>/teamboard pnpm test`. Never use the Neon URLs in the root `.env`. When done, `docker compose -p <project> down -v`.
- Frozen: the schema and migrations, `package.json` files, the lockfile, `.env.example`, `src/lib/env.ts`. If you truly need a change, keep it minimal and call it out in the PR body.
- Secret-shaped strings in tests are built at runtime. No tight wall-clock asserts (1.5 s or more).
- The gh account authors the PRs, so reviewers post verdicts as comments.

## Database (`apps/web/src/db`)

- `client.ts`: `getDb()`, `getDbHandle()`, `closeDb()`, `ensureAppRole()`. The runtime refuses to serve unless connected as `teamboard_app`.
- `tx.ts`: `withOrgTx(ctx: OrgContext, fn)` gives an `OrgTx` (sets `app.org_id`, `app.user_id`); `withSystemTx(fn)`; `currentTx()`, `tryCurrentTx()`; `createTxRunner` (tests).
- Schema: `db/schema/{auth,tenant,system,index}.ts`. Tenant tables come from `@/db/schema/tenant`. The `@/db/schema` barrel, `schema/auth` and `schema/system` are import-restricted (see eslint.config.mjs).
- Test harness: `src/test/db-harness.ts` `createTestDatabase()` returns `{ownerUrl, appUrl, owner, app, appWith, close}`. Use `describe.skipIf(!dbAvailable)` for DB suites; CI fails them if the DB is missing. `src/test/race.ts`: `raceN(n, fn)`.

## Auth and context (`apps/web/src/server/auth`)

- `OrgContext` `{ organizationId, userId, role }` is branded at type level AND at runtime (WeakSet). It is minted only by `resolveOrgContext(headers?)` or by `systemOrgContext()` in `server/kit/system-context.ts`, which is import-restricted. Plain objects are rejected as `unauthenticated`.
- `UserContext` is `{ userId, email, activeOrganizationId | null }`, from `resolveUserContext`.
- `getAuth()` is a lazy Better Auth singleton. The HTTP allowlist in `http-allowlist.ts` lets only sign-up, sign-in, sign-out and get-session through to Better Auth.
- `server/auth/organizations.ts` is the only code outside Better Auth that touches the organization, member, invitation and session tables. It may only be imported from `server/endpoints/{org,members}.ts` and `server/auth/**`.

## Permissions (`packages/shared`)

- `@teamboard/shared/permissions`: `can(role, resource, action)`, `PERMISSIONS`, `Permission`.
  - organization: read, update, delete
  - member: read, create, update, delete
  - invitation: read, create, cancel
  - board: read, create, update, delete
  - task: read, create, update, move, delete
  - audit: read
  - billing: read, manage
  - ai: use
- `@teamboard/shared/roles`: `ROLES`, `Role`.
- `@teamboard/shared/errors`: codes and HTTP statuses:
  - unauthenticated 401, not_found 404, forbidden 403, invalid_input 400
  - stale 409, conflict 409, limit_reached 403, rate_limited 429
  - replay_miss 404, unavailable 503
- Throwables: `NotFound`, `Stale`, `LimitReached`, `RateLimited`, `ReplayMiss`, `Unavailable`, and others.
- Subpath exports already declared: `board`, `billing`, `ai`, `plan-limits`. Create their `src/*.ts` targets.

## Endpoint kit (`apps/web/src/server/kit`)

- `defineAction`, `defineQuery`, `defineRoute({ id, access, input | params, handler })`.
- `access` is `{kind:"org", permission:[resource, action]}`, `{kind:"user"}` or `{kind:"public", auth:"signature"|"none"}`.
- Handler: `(ctx, tx, input, meta: {requestId, request?})`. Org access runs inside `withOrgTx` with `tx: OrgTx`; user access runs in `withSystemTx`; public access gets a null `tx`.
- Endpoint objects expose `.action(raw)`, `.run(ctx, raw)` and, for routes, `.handler`.
- File layout per group:
  - `server/endpoints/<group>.ts`
  - `server/endpoints/__cases__/<group>.cases.ts`
  - `app/_actions/<group>.ts` (`"use server"`; only `export const x = ep.action`)
  - routes: `app/api/**/route.ts` with `export const GET = ep.handler`
- `"use server"` anywhere else fails the inventory test.
- Cases: `export default defineCases("<group>", { "<id>": { input: (w) => ..., isolation: "not_found"|"empty"|"own_only"|"public", check? } })`, imported from `../__suites__/cases`. The permission suite derives expectations from `can()`. Remove your cells from `__suites__/pending-cells.ts`.
- The harness world (`__suites__/harness.ts`, `buildWorld()`) has:
  - `w.a` / `w.b` with `users[role]`, `board`, `columns`, `tasks`, `invitation`, `customer`, `webhookEvent` and `aiCall`
  - `w.ctxOf(user)`, `w.counts(orgId)`, `w.reset()`
  - If you add tenant rows, extend `seedOrg`.
- `writeAudit(tx: OrgTx, { actorId, action, targetType, targetId?, boardId?, summary?, requestId? })`. It uses the same transaction; the organization comes from `app_org()`.
- `assertWithinLimit(tx: OrgTx, key: LimitKey, count: () => Promise<number>)` locks the subscriptions row, then counts. It throws `PlanLimitReached`.
- `consumeAiAction(tx: OrgTx)` is one atomic upsert on `usage_counters` (metric `ai_actions`).
- `rateLimit(key, limit, windowSeconds)` uses its own connection and throws `RateLimited`.
- `enterOrg(tx, ctx)` scopes a system or user transaction to an org.
- Logging: `@/lib/logger`, with a closed field set. Never log inputs, emails or payloads.

## Seed (`apps/web/src/db/seed`, `src/lib/seed-manifest.ts`)

- `seed(db, { referenceDate, rngSeed })`, `seedDigest(db)`. The CLI is `pnpm db:seed` (owner URL, local hosts only unless `SEED_ALLOW_REMOTE=1`).
- Manifest:
  - `SEED_ORGS`: `acme` = `seed-org-acme` "Acme Robotics" (pro); `globex` = `seed-org-globex` "Globex Studio" (free, at 2/2 boards, 3/3 seats, 10/10 AI).
  - `SEED_USERS`: avery, blake, casey, devon, emery, finley, harper, jules, kai, logan, gina, hugo; emails `<first>.<last>@example.com`.
  - `DEMO_USERS_BY_ORG`:
    - acme: owner avery, admin blake, member casey, viewer kai
    - globex: owner gina, admin hugo, member blake
  - `MULTI_ORG_USER` = blake.
  - `SEED_BOARDS`:
    - `seed-board-acme-q4-launch` "Q4 Launch"
    - `seed-board-acme-platform` "Platform Reliability"
    - `seed-board-globex-brand` "Brand Refresh"
    - `seed-board-globex-content` "Content Calendar"
  - Columns: Backlog, In progress, Review, Done (done). 40 tasks per board.
  - `POISON_CANARIES` (8 poisoned tasks; the outsider is "Mallory Quinn").
- Billing seed: `billing_customers` / `subscriptions` with provider `fake`, ids `cus_seed_<org>`, `sub_seed_acme`.
- Seeded audit actions: `task.created|updated|moved|assigned|completed`, `board.created|renamed`, `member.invited|role_changed`, `ai.task_drafted`, `ai.summary_generated`, `billing.synced`. Seeded board event types: `task.created`, `task.moved` (T14 may align the payload shape).

## UI (`apps/web/src/components/ui`, import from `@/components/ui`)

- Primitives:
  - Button (variant primary|secondary|ghost|danger)
  - IconButton (label, icon)
  - Input, Textarea, Select (label, hint, error)
  - Dialog (open, onOpenChange, title)
  - Panel (title, actions)
  - Table (caption, columns, rows, rowKey)
  - Badge
  - StatusBadge (status good|warning|serious|critical, plus a label)
  - Meter (label, value, max)
  - Kbd
  - Skeleton
  - EmptyState
  - ErrorState (onRetry)
  - ToastProvider plus `useToast().show({title, tone})`
  - Icon
- Tokens only (no hex; a test enforces it). Numerals and IDs in Geist Mono. Status shown as icon plus label. Screenshots light and dark at 390 and 1360 go in docs/screenshots.
