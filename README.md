# TeamBoard: multi-tenant team boards with realtime sync, RBAC, billing and AI drafts

Version 1.0.0 · CI, coverage and eval gates run in GitHub Actions (`.github/workflows/ci.yml`)

> **Private project.** This repository is private and stays private. The live demo, https://teamboard-saas-psi.vercel.app, sits behind Vercel Deployment Protection (Vercel login required), so it is not publicly reachable. The screenshots below show it. **All data is synthetic, billing is a local fake that signs Stripe-shaped webhooks, and the deployed AI replays recordings.** Nothing is real.

![Board page, light theme, 1360 px wide: four columns of task cards with assignee, priority and due date, and a live-connection indicator](docs/screenshots/board-light-1360.png)

## At a glance

- **What it is:** a multi-tenant B2B kanban app (Next.js 16, Postgres, Better Auth) where organizations, invitations, four roles, a realtime board, an audit log, plan limits and AI task drafts all work end to end on synthetic data.
- **Problem it solves:** small teams sharing one SaaS need four guarantees: nobody outside the organization can read a board, a viewer cannot edit, concurrent moves do not lose work, and a plan limit lifts exactly once after paying.
- **Key capabilities:** two-layer tenant isolation (repository filter plus Postgres RLS); one permission matrix for owner/admin/member/viewer; optimistic board with SSE catch-up from a persisted event log; idempotent, order-independent billing webhooks; AI drafts and weekly summaries with validated output.
- **Tech stack:** TypeScript (strict), Next.js 16, React, Postgres 17 (Neon, Docker locally), Drizzle, Better Auth with organizations, Zod, dnd-kit, cmdk, Stripe SDK (test mode, optional), Vitest, Playwright, axe, Lighthouse, pnpm, Turborepo, Vercel.
- **Results (measured):** see [Quality](#quality). Examples: NL task creation field match 0.997 and summary faithfulness 0.988 on held-out evals; 0 leaks across 36 endpoints in the isolation suite; realtime publish-to-frame p95 478 ms locally; webhook acknowledge p95 under 5 ms locally.
- **Status and version:** v1.0.0, deployed 2026-11-30.
- **Data:** synthetic only (2 organizations, 12 users, 4 boards, 160 tasks, 600 audit events from a deterministic seed). No real customers, no real money, no emails sent.
- **Where to look:** [Case study](docs/case-study.md) · [Architecture](docs/architecture.md) · [Decisions](docs/decisions.md) · [Evals](docs/evals.md) · [Build log](docs/build-log.md)

## Contents

[Why this exists](#why-this-exists) · [Features](#features) · [Screenshots](#screenshots) · [Architecture](#architecture) · [Tenant isolation matrix](#tenant-isolation-matrix) · [Product decisions](#product-decisions-why-x-over-y) · [Tech stack](#tech-stack) · [Quality](#quality) · [Built with agents](#built-with-agents) · [Run locally](#run-locally-in-under-5-minutes) · [Trade-offs](#trade-offs-and-what-i-would-do-next) · [Author](#author)

## Why this exists

Multi-tenant SaaS fails in a few predictable ways: a missing tenant filter leaks another company's data, a permission check lives in a component instead of the server, two people edit at once and one loses work, a duplicated webhook upgrades a plan twice. TeamBoard is a small product built to make each of those failure modes testable, and to show the tests.

## Features

- Organizations, invitations (copy a link; no email is sent) and four roles, with every control gated by one permission matrix.
- Kanban board that stays in sync across sessions: optimistic moves, keyboard moves, drag and drop, stale-write rollback with a message.
- Append-only audit log written in the same transaction as each change, plus a per-board activity feed.
- Plan limits (boards, seats, AI actions) with usage meters, an upgrade flow through a fake checkout, and a billing page with webhook redelivery.
- Natural-language task creation and a weekly board summary (replay of recorded model output on the deploy).
- Command palette (Cmd/Ctrl+K), shortcut help, light and dark themes, loading, error and empty states.

## Screenshots

Light and dark, at 390 and 1360 px, are in [docs/screenshots](docs/screenshots).

![Board page, dark theme, 1360 px](docs/screenshots/board-dark-1360.png)
![Task dialog, light theme, 1360 px](docs/screenshots/task-dialog-light-1360.png)
![Board page on a 390 px phone screen, light theme](docs/screenshots/board-light-390.png)
![Sign-in page, light theme, 1360 px](docs/screenshots/auth-sign-in-light-1360.png)

No demo GIF: it could not be recorded in the build environment. The script to record one is in [docs/demo-script.md](docs/demo-script.md).

## Architecture

```mermaid
flowchart TB
  subgraph browser["Browser (two sessions in e2e)"]
    ui["Server-rendered pages + client islands"]
    engine["SyncEngine: confirmed state + pending mutations"]
    stream["EventSource, JSON polling fallback"]
  end

  subgraph web["apps/web: Next.js 16 on Vercel, Node runtime, behind Deployment Protection"]
    app["src/app: pages, _actions/*.ts, route.ts (thin exports only)"]
    endpoints["server/endpoints/*: defineAction, defineQuery, defineRoute"]
    kit["server/kit: pipeline, registry, audit, limits, rate limit"]
    auth["server/auth: Better Auth + organizations, OrgContext, HTTP allowlist"]
    repo["server/repo: tenant-scoped repository (OrgTx only)"]
    realtime["server/realtime: RealtimeTransport (pg-tail, memory)"]
    billing["server/billing: BillingProvider (fake, stripe), webhook, jobs, processor"]
    ai["server/ai: LlmProvider (replay, claude-cli, fake), validators, budget"]
    db["db: pg pool, withOrgTx, withSystemTx, Drizzle schema"]
  end

  subgraph shared["packages/shared (pure, no I/O)"]
    perms["permissions matrix, roles, errors"]
    board["board events, reducer, ordering, SyncEngine"]
    limits["plan limits, billing state, AI schemas"]
  end

  pg[("Postgres 17: Neon pooled endpoint or Docker<br/>owner role: migrations, seed<br/>teamboard_app: runtime, RLS enforced")]
  stripe["Stripe test mode (optional, local only)"]
  cli["claude CLI (local and evals only)"]
  rec["Committed recordings (replay)"]

  ui --> app
  engine --> ui
  stream --> engine
  stream -- "GET /api/boards/:id/events" --> app
  app --> endpoints
  endpoints --> kit
  kit --> auth
  kit --> repo
  kit --> perms
  kit --> limits
  endpoints --> realtime
  endpoints --> billing
  endpoints --> ai
  repo --> db
  auth --> db
  realtime --> repo
  billing --> repo
  ai --> repo
  db --> pg
  engine --> board
  billing -. "stripe provider" .-> stripe
  stripe -. "stripe listen, local only" .-> app
  ai -. "claude-cli provider" .-> cli
  ai --> rec
```

Key decisions (full list in [docs/decisions.md](docs/decisions.md), ADR-001 to ADR-038):

- Every tenant query goes through `server/repo` with an `OrgContext` derived from the session on the server; Postgres RLS is a second layer, and the app connects as a non-owner role.
- Board mutation, `board_events` row and audit row commit in one transaction; the realtime transport only says "look again" and clients catch up from the persisted log.
- Webhooks: verify the raw body, dedupe by event ID, acknowledge, then process by re-fetching provider state.
- AI returns a draft or a summary; a confirmed draft goes through the same `tasks.create` as manual creation.

## Tenant isolation matrix

Real output of the isolation suite: organization B's owner calls every endpoint with organization A's IDs, once as the app role (RLS plus repository filter) and once as the owner role (repository filter only, RLS bypassed). `not_found` means a foreign ID is a 404; `own_only` means the endpoint takes no foreign ID and only ever returns the caller's own organization. Run on 2026-11-30 with `pnpm --filter @teamboard/web exec vitest run src/server/endpoints/__suites__/` (needs `DATABASE_URL_TEST`): 3 suites, 157 tests passed.

| Endpoints                                                                                                                                                                                                                                                                                                                                              | App role  | Owner role |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------- |
| `ai.draftTask`, `ai.summary`, `audit.boardActivity`, `invitations.revoke`, `invitations.get`, `invitations.accept`, `members.remove`, `members.changeRole`, `billing.completeFakeCheckout`, `billing.redeliver`, `boards.rename`, `boards.archive`, `org.setActive`, `realtime.events`, `tasks.snapshot`, `tasks.create`, `tasks.update`, `tasks.move` | not_found | not_found  |
| `ai.usage`, `audit.list`, `members.list`, `invitations.list`, `members.invite`, `members.leave`, `billing.overview`, `billing.startCheckout`, `billing.cancel`, `billing.resume`, `billing.listEvents`, `billing.retryJobs`, `boards.list`, `boards.create`, `org.current`, `org.listMine`, `org.create`, `org.delete`                                 | own_only  | own_only   |

Total: 36 endpoints, 0 leaks in either layer. The permission suite runs the same endpoints for 4 roles plus anonymous (expected result from `can()`), and an inventory test fails when an exported action or route is not registered or has no case.

## Product decisions: why X over Y

- **Postgres RLS plus a scoped repository, not either alone.** Each layer is tested with the other disabled, so a mistake in one does not become a leak ([ADR-015](docs/decisions.md)).
- **SSE tail of a persisted log, not WebSockets or a hosted realtime service.** It runs on Vercel functions, reconnects from the last sequence, and falls back to polling ([ADR-012](docs/decisions.md)).
- **A fake billing provider with signed payloads, not live Stripe on the deploy.** The same webhook pipeline runs everywhere; contract tests pin Stripe's payload shape and Stripe test mode works locally ([ADR-006](docs/decisions.md), [ADR-018](docs/decisions.md)).
- **Replay of recorded AI output on the deploy, not live calls.** No API spend and deterministic demos; live runs happen locally through the `claude` CLI for evals ([ADR-007](docs/decisions.md), [ADR-035](docs/decisions.md)).
- **Better Auth with its organizations plugin behind an HTTP allowlist, not Clerk.** Self-hosted in the same database, so membership lives under the same transactions ([ADR-005](docs/decisions.md), [ADR-014](docs/decisions.md)).

## Tech stack

- **App:** TypeScript strict, Next.js 16 (Node runtime), React, Better Auth, Zod, Drizzle, node-postgres, dnd-kit, cmdk.
- **Data:** Postgres 17 (Neon pooled endpoint on the deploy, Docker locally), two roles (owner for migrations, `teamboard_app` at runtime so RLS applies).
- **Shared:** `packages/shared` (permission matrix, board reducer and sync engine, plan limits, AI schemas; pure, no I/O).
- **AI:** `LlmProvider` with `replay` (deployed), `claude-cli` (local and evals), `fake` (tests).
- **Billing:** `BillingProvider` with `fake` (default) and `stripe` (test mode, local).
- **Quality:** Vitest, Playwright, axe, Lighthouse, custom eval runner.
- **Infra:** pnpm workspaces, Turborepo, GitHub Actions, Vercel with Deployment Protection.

## Quality

All numbers are from real runs on one Apple-silicon laptop (production build, Docker Postgres, replay AI, fake billing) unless marked otherwise. Sources: [docs/build-log.md](docs/build-log.md), [docs/evals.md](docs/evals.md).

| Metric                              | Value (from real runs)                                                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests / coverage                    | `pnpm test` at the H6 gate: 931 web tests; web 94.3% statements, 85.3% branches, 95.3% functions, 96.9% lines; shared 97.3% / 92.0% / 98.1% / 98.9%. CI fails below 80% on named security-critical files                |
| e2e                                 | 3 flows (org-rbac, realtime-board, billing-limits); soak: 120 of 120 passed locally with no retries                                                                                                                     |
| Eval results (held-out, 2026-11-30) | NL field match 0.997; schema-valid 100%; 0 invented assignees; unresolved flagged 0.947 (18 of 19); summary faithfulness 0.988 (162 of 164); citation validity 100%; injection followed / leaks / foreign IDs 0 / 0 / 0 |
| Lighthouse / accessibility          | Local production build: sign-in perf 100, a11y 100; board perf 100, a11y 100 (LCP 1660 ms, CLS 0.001, TBT 12 ms). axe (wcag2a, 2aa, 21aa) on 5 pages, light and dark: no serious or critical findings                   |
| Realtime latency                    | Publish to frame, cross-instance path, 200 frames: p50 319 ms, p95 478 ms (target p95 1 s). Deployed, by hand, 15 moves through the Vercel CLI: p50 107 ms, p95 402 ms                                                  |
| Webhook acknowledge                 | p95 4.6, 4.3, 3.4 ms over 100 signed deliveries x 3 runs (target 200 ms)                                                                                                                                                |
| Optimistic paint                    | p95 15 ms with the server response held 1 s (target 100 ms)                                                                                                                                                             |
| p95 NL draft latency                | Live `claude-cli` 6.86 s (82 calls); replay on the server 4.2 ms                                                                                                                                                        |
| Cost per request                    | Actual API spend $0. API-equivalent estimate, median: $0.000425 per NL draft, $0.008462 per weekly summary                                                                                                              |

Limits: one held-out run per eval suite, one labeller, and the faithfulness judge is the same model family as the generator. See [docs/evals.md](docs/evals.md).

## Built with agents

TeamBoard was built with the portfolio factory: an orchestrator (Opus) delegating to role subagents defined in `.claude/agents` (architect, implementer, code-reviewer, security-reviewer, test-engineer, e2e-verifier, eval-engineer, docs-writer, release-manager, scribe, market-researcher). From the build log and the repository:

- The plan is 40 tasks scheduled as a 20-PR merge map (ADR-029); 32 pull requests were merged by the end of the hardening phase.
- Review loops are recorded per PR in the build log: M01, M02, M03 and M04a each took one review loop, and M05a merged on first pass. Reviews found real defects: lint-boundary bypasses, an `ai.summary` permission gap for viewers, a future-dated webhook signature that was accepted.
- Planning hit the 5-hour usage limit in six attempts before the seventh committed the plan; that is in the log too.
- The human set scope and constraints (private repo, Deployment Protection on, synthetic data, no external publishing, subscription-only AI) and approved decisions; agents wrote and reviewed the code.

Details, including what did not go well: [docs/build-log.md](docs/build-log.md) and [docs/case-study.md](docs/case-study.md).

## Run locally in under 5 minutes

Requirements: Node 22, pnpm 12, Docker. No API keys needed (replay AI, fake billing). Verified in a clean worktree on 2026-11-30 (`pnpm setup` output, `/api/health` returned `{"db":"ok","rls":"enforced"}`, sign-in page 200).

```bash
pnpm install
docker compose up -d --wait db
cp .env.example .env && sed -i.bak -e 's#^DATABASE_URL=$#DATABASE_URL=postgres://teamboard:teamboard@localhost:5432/teamboard#' -e 's#^DATABASE_URL_APP=$#DATABASE_URL_APP=postgres://teamboard_app:teamboard_app@localhost:5432/teamboard#' -e 's#^DEMO_MODE=false#DEMO_MODE=true#' .env && rm .env.bak
pnpm setup   # fills local secrets, builds shared, migrates, creates the app role, seeds
pnpm dev     # http://localhost:3000, one-click demo sign-in on the sign-in page
```

If port 5432 is taken, set `PG_PORT` for Docker and use the same port in the two URLs. Checks: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` (database tests need `DATABASE_URL_TEST`, a local Postgres only). Evals: `pnpm evals:check`.

## Trade-offs and what I would do next

- The deploy replays AI recordings, so it shows the UI and validation paths, not live model quality; live quality is only in the evals, which are small and single-labeller.
- Fake billing exercises the real webhook pipeline but not Stripe's network behaviour; Stripe test mode was only run locally.
- `pg-tail` realtime is dominated by its 500 ms poll on the cross-instance path. A pub/sub transport behind `RealtimeTransport` would cut that.
- Not done: rate limits on billing endpoints, a bounded pool wait in `getDbHandle()`, a queue scoped to one organization for `retryJobs`; the soak workflow has not been run in GitHub Actions.
- Latency figures are laptop numbers; deployed latency was measured by hand once, from outside the browser.

## Author

**Juan Escobar**

- GitHub: https://github.com/juanescobarSV
- LinkedIn: https://www.linkedin.com/in/juanescobarsv/
- Other projects: churn-radar (predict churn, then ask your data why); pr-review-copilot (pull request reviewer on the Claude Agent SDK with an eval suite).
