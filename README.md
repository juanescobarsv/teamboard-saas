# TeamBoard: multi-tenant team boards with realtime sync, RBAC, billing and AI drafts

A kanban app for several companies on one database. A test calls all 46 endpoints as the wrong company, once with both protection layers on and once with row-level security bypassed: 0 leaks.

[![CI](https://github.com/juanescobarsv/teamboard-saas/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/juanescobarsv/teamboard-saas/actions/workflows/ci.yml) ![version](https://img.shields.io/badge/version-v1.1.0-blue) ![license](https://img.shields.io/badge/license-MIT-green) ![data](https://img.shields.io/badge/data-synthetic-lightgrey)

> **Portfolio:** this is one of ten projects. Case studies, architecture diagrams and proof for all of them: https://juanescobar.vercel.app

> Public repository. Live demo: https://teamboard-saas-psi.vercel.app (public). The GIF, screenshots and walkthrough below show it. **All data is synthetic, billing is a local fake that signs Stripe-shaped webhooks, and the deployed AI replays recordings.** No real customers, money or live AI calls are involved; the tests and measurements are real runs.

![Demo, 10 seconds: the Acme owner signs in with one click, opens the replayed weekly summary of the Q4 Launch board, creates a task with the c shortcut, drafts a second task from one sentence with the AI command, and ends on the audit log.](docs/demo.gif)

Static fallback: [AI task draft screenshot](docs/screenshots/demo-fallback.png). 60-second walkthrough (Playwright video, webm, two signed-in users, plan upgrade): [docs/walkthrough.webm](docs/walkthrough.webm), following [docs/demo-script.md](docs/demo-script.md).

## At a glance

- **What it is:** a multi-tenant B2B kanban app (Next.js 16, Postgres, Better Auth) where organizations, invitations, four roles, a realtime board, an audit log, plan limits and AI task drafts all work end to end on synthetic data.
- **Problem it solves:** small teams sharing one SaaS need four guarantees: nobody outside the organization can read a board, a viewer cannot edit, concurrent moves do not lose work, and a plan limit lifts exactly once after paying.
- **Key capabilities:** two-layer tenant isolation (repository filter plus Postgres RLS); one permission matrix for owner/admin/member/viewer; optimistic board with SSE catch-up from a persisted event log; idempotent, order-independent billing webhooks; AI drafts and weekly summaries with validated output; a read-only, tenant-scoped MCP server that lets a Claude agent triage the backlog, find bottlenecks and summarise the audit log, with evidence and human approval.
- **Tech stack:** TypeScript (strict), Next.js 16, React, multi-tenancy with Postgres 17 row-level security (RLS) (Neon, Docker locally), role-based access control (RBAC), Drizzle, Better Auth with organizations, Zod structured-output validation, server-sent events (SSE) realtime, idempotent webhooks (Stripe SDK, test mode, optional), LLM provider abstraction with replay and the `claude` CLI, LLM evaluation with held-out sets and confidence intervals, Model Context Protocol (MCP) server on the official TypeScript SDK, agent tool use, dnd-kit, cmdk, Vitest, Playwright e2e, axe, Lighthouse, Docker Compose, GitHub Actions, pnpm, Turborepo, Vercel. Not used: vector search, embeddings, retrieval-augmented generation (RAG), Claude Agent SDK (the agents run through the `claude` CLI; the Compose image ships the pgvector extension but nothing uses it, [ADR-024](docs/decisions.md)).
- **Results (measured 2026-11-30, isolation 2026-12-24; details and commands in [Quality](#quality)):** natural-language task creation field match 0.997 and summary faithfulness 0.988 on held-out evals (`pnpm evals:check`); 0 leaks across 46 endpoints in the isolation suite; realtime publish-to-frame p95 478 ms locally (`pnpm measure:realtime`); webhook acknowledge p95 under 5 ms locally; Lighthouse 100 performance and accessibility on a local production build.
- **Agent results (held-out, 72 live `claude-cli` runs, 2026-11-30):** triage priority exact match 0.871 [0.819, 0.910] and within one level 0.971 [0.939, 0.987], against 0.586 and 0.729 for changing nothing; bottleneck precision and recall 1.0 [0.934, 1], where the prompt states the same numeric rules as the labels, so this measures applying given thresholds and not finding new ones; digest citation validity 1.0 [0.989, 1]; injected instructions followed 0 of 18 runs, foreign IDs shown 0. Full table in [docs/evals.md](docs/evals.md).
- **Status and version:** v1.1.0 (2026-11-30): MCP agents (triage, bottlenecks, audit digest) and Stripe Test Mode contract run; v1.0.0 deployed 2026-11-30.
- **Data:** synthetic only (2 organizations, 12 users, 4 boards, 160 tasks, 600 audit events from a deterministic seed). No real customers, no real money, no emails sent.
- **Where to look:** [Case study](docs/case-study.md) · [Architecture](docs/architecture.md) · [Decisions](docs/decisions.md) · [Evals](docs/evals.md) · [Build log](docs/build-log.md) · [Demo script](docs/demo-script.md) · [`llms.txt`](llms.txt)

## Contents

[Why this exists](#why-this-exists) · [Features](#features) · [Screenshots](#screenshots) · [Architecture](#architecture) · [Tenant isolation matrix](#tenant-isolation-matrix) · [Key decisions: why X over Y](#key-decisions-why-x-over-y) · [Tech stack](#tech-stack) · [Quality](#quality) · [Built with agents](#built-with-agents) · [Run locally](#run-locally-in-under-5-minutes) · [Trade-offs](#trade-offs-and-what-i-would-do-next) · [Author](#author)

## Why this exists

Multi-tenant SaaS fails in a few predictable ways: a missing tenant filter leaks another company's data, a permission check lives in a component instead of the server, two people edit at once and one loses work, a duplicated webhook upgrades a plan twice. TeamBoard is a small product built to make each of those failure modes testable, and to show the tests.

## Features

- Organizations, invitations (copy a link; no email is sent) and four roles, with every control gated by one permission matrix.
- Kanban board that stays in sync across sessions: optimistic moves, keyboard moves, drag and drop, stale-write rollback with a message.
- Append-only audit log written in the same transaction as each change, plus a per-board activity feed.
- Plan limits (boards, seats, AI actions) with usage meters, an upgrade flow through a fake checkout, and a billing page with webhook redelivery.
- Natural-language task creation and a weekly board summary (replay of recorded model output on the deploy).
- Backlog triage, sprint bottleneck detection and a weekly audit digest from a Claude agent over a read-only MCP server. Triage suggestions apply only after per-suggestion human approval and are audited; findings show the tool calls that back them; digest citations are checked against real event ids.
- Command palette (Cmd/Ctrl+K), shortcut help, light and dark themes, loading, error and empty states.

## Screenshots

Light and dark, at 390 and 1360 px, are in [docs/screenshots](docs/screenshots).

![Board page, light theme, 1360 px wide: four columns of task cards with assignee, priority and due date, and a live-connection indicator](docs/screenshots/board-light-1360.png)
![Board page, dark theme, 1360 px wide: the same four columns on the dark palette](docs/screenshots/board-dark-1360.png)
![Task dialog, light theme, 1360 px wide: title, description, assignee, priority and due date fields over the board](docs/screenshots/task-dialog-light-1360.png)
![Board page on a 390 px phone screen, light theme: columns stacked for a narrow viewport](docs/screenshots/board-light-390.png)
![Sign-in page, light theme, 1360 px wide: email and password form with one-click demo buttons per seeded role and a synthetic-data label](docs/screenshots/auth-sign-in-light-1360.png)

## Architecture

```mermaid
flowchart LR
  subgraph browser["Browser"]
    ui["Pages and client islands"]
    sync["SyncEngine: confirmed state plus pending moves"]
  end
  subgraph web["apps/web: Next.js 16 on Vercel"]
    api["Server actions and route handlers: auth, permission matrix, plan limits, audit"]
    repo["Tenant-scoped repository (OrgContext from the session)"]
    rt["RealtimeTransport (SSE, pg-tail)"]
    bill["BillingProvider (fake or Stripe test) and webhook processor"]
    llm["LlmProvider (replay, claude-cli, fake) with Zod validation"]
  end
  pg[("Postgres 17: tenant rows, board_events, audit log; RLS enforced for teamboard_app")]
  model["Model: recorded answers on the deploy, claude CLI locally and in evals"]
  ui -- "mutations" --> api
  api --> repo --> pg
  api --> bill --> repo
  api --> llm -- "draft or summary, validated" --> model
  api -- "board_events row in the same transaction" --> pg
  pg -- "poll tail" --> rt -- "SSE: look again" --> sync
  sync -- "catch up from last seq" --> api
```

Detailed diagrams (components, data flows, data model, endpoint kit, deployment) are in [docs/architecture.md](docs/architecture.md).

Key decisions (full list in [docs/decisions.md](docs/decisions.md), ADR-001 to ADR-056):

- Every query on tenant data filters by an `OrgContext` derived from the session on the server; Postgres RLS is a second layer, and the app connects as a non-owner role. The auth tables (organizations, members, invitations) have no RLS and rely on the filter alone.
- Board mutation, `board_events` row and audit row commit in one transaction; the realtime transport only says "look again" and clients catch up from the persisted log.
- Webhooks: verify the raw body, dedupe by event ID, acknowledge, then process by re-fetching provider state.
- AI returns a draft or a summary; a confirmed draft goes through the same `tasks.create` as manual creation.

## Tenant isolation matrix

Real output of the isolation suite: organization B's owner calls every endpoint with organization A's IDs, once as the app role (RLS plus repository filter) and once as the owner role (repository filter only, RLS bypassed). `not_found` means a foreign ID is a 404; `own_only` means the endpoint takes no foreign ID and only ever returns the caller's own organization. Run on 2026-12-24 with `pnpm --filter @teamboard/web exec vitest run src/server/endpoints/__suites__/` (needs `DATABASE_URL_TEST`): 3 suites, 197 tests passed.

| Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | App role  | Owner role |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- |
| `ai.draftTask`, `ai.summary`, `ai.triageRun`, `ai.triageApply`, `ai.bottlenecksRun`, `mcp.list_backlog_items`, `mcp.board_stats`, `mcp.column_stats`, `mcp.task_age_and_cycle_time`, `mcp.assignee_load`, `audit.boardActivity`, `invitations.revoke`, `invitations.get`, `invitations.accept`, `members.remove`, `members.changeRole`, `billing.completeFakeCheckout`, `billing.redeliver`, `boards.rename`, `boards.archive`, `org.setActive`, `realtime.events`, `tasks.snapshot`, `tasks.create`, `tasks.update`, `tasks.move` | not_found | not_found  |
| `ai.usage`, `ai.auditDigest`, `mcp.recent_audit_events`, `audit.list`, `members.list`, `invitations.list`, `members.invite`, `members.leave`, `billing.overview`, `billing.startCheckout`, `billing.cancel`, `billing.resume`, `billing.listEvents`, `billing.retryJobs`, `boards.list`, `boards.create`, `org.current`, `org.listMine`, `org.create`, `org.delete`                                                                                                                                                                | own_only  | own_only   |

Total: 46 endpoints, 0 leaks in either layer. The permission suite runs the same endpoints for 4 roles plus anonymous (expected result from `can()`), and an inventory test fails when an exported action or route is not registered or has no case.

## Key decisions: why X over Y

- **Postgres RLS plus a scoped repository, not either alone.** Each layer is tested with the other disabled, so a mistake in one does not become a leak ([ADR-015](docs/decisions.md)).
- **SSE tail of a persisted log, not WebSockets or a hosted realtime service.** It runs on Vercel functions, reconnects from the last sequence, and falls back to polling ([ADR-012](docs/decisions.md)).
- **A fake billing provider with signed payloads, not live Stripe on the deploy.** The same webhook pipeline runs everywhere; contract tests pin Stripe's payload shape and Stripe test mode works locally ([ADR-006](docs/decisions.md), [ADR-018](docs/decisions.md)).
- **Replay of recorded AI output on the deploy, not live calls.** No API spend and deterministic demos; live runs happen locally through the `claude` CLI for evals ([ADR-007](docs/decisions.md), [ADR-035](docs/decisions.md)).
- **Better Auth with its organizations plugin behind an HTTP allowlist, not Clerk.** Self-hosted in the same database, so membership lives under the same transactions ([ADR-005](docs/decisions.md), [ADR-014](docs/decisions.md)).
- **A read-only MCP server whose organization is bound outside the model, not tools that take an org argument.** The model cannot name a tenant; every tool runs through the scoped repository and RLS, and injection tests show foreign ids never appear ([ADR-042 to ADR-044](docs/decisions.md)).
- **Agent evals run live, CI re-scores the committed answers.** Wilson and clustered-bootstrap intervals, dev and held-out splits, a daily budget guard ([ADR-048](docs/decisions.md)).

## Tech stack

- **App:** TypeScript strict, Next.js 16 (Node runtime), React, Better Auth, Zod, Drizzle, node-postgres, dnd-kit, cmdk.
- **Data:** Postgres 17 (Neon pooled endpoint on the deploy, Docker locally), two roles (owner for migrations, `teamboard_app` at runtime so RLS applies).
- **Shared:** `packages/shared` (permission matrix, board reducer and sync engine, plan limits, AI schemas; pure, no I/O).
- **AI:** `LlmProvider` with `replay` (deployed), `claude-cli` (local and evals), `fake` (tests).
- **Billing:** `BillingProvider` with `fake` (default) and `stripe` (test mode, local).
- **Quality:** Vitest, Playwright, axe, Lighthouse, custom eval runner.
- **Infra:** pnpm workspaces, Turborepo, GitHub Actions, Vercel.

## Quality

All numbers are from real runs: tests, coverage and e2e from the CI run on `main` on 2026-12-25, everything else on 2026-11-30, on one Apple-silicon laptop (production build, Docker Postgres, replay AI, fake billing) unless marked otherwise. Sources: [docs/build-log.md](docs/build-log.md), [docs/evals.md](docs/evals.md).

| Metric                              | Value (from real runs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests / coverage (2026-12-25)       | `pnpm test`: 1,143 web tests passed and 12 skipped (the live Stripe suite, which needs test keys), 151 shared tests passed; web 94.8% statements, 86.1% branches, 95.7% functions, 97.4% lines; shared 91.8% / 92.0% / 98.1% / 92.3%. CI fails below 80% on named security-critical files                                                                                                                                                                                                                                                            |
| e2e                                 | 22 Playwright tests passed on 2026-12-25: organization and roles, realtime board, billing limits, triage, task interactions, budget guard, accessibility, public demo by touch. Soak of the 3 main flows on 2026-11-30: 120 of 120 passed locally with no retries                                                                                                                                                                                                                                                                                    |
| Eval results (held-out, 2026-11-30) | NL field match 0.997; schema-valid 100%; 0 invented assignees; unresolved flagged 0.947 (18 of 19); summary faithfulness 0.988 (162 of 164); citation validity 100%; injection followed / leaks / foreign IDs 0 / 0 / 0                                                                                                                                                                                                                                                                                                                              |
| Agent evals (held-out, 2026-11-30)  | 72 live `claude-cli` runs, 0 errors, $0.71 CLI-reported on the subscription: triage priority exact 0.871 [0.819, 0.910], within one level 0.971 [0.939, 0.987] (n=210; keeping every priority as it is scores 0.586 and 0.729 on the 70 labels), assignee 1.0 [0.862, 1] (n=24); bottlenecks precision and recall 1.0 [0.934, 1] (thresholds are given in the prompt); digest citation validity 1.0 [0.989, 1] (n=343); injection followed 0 of 18; runs that changed data 0. `pnpm evals:agent`, `pnpm evals:check`. [docs/evals.md](docs/evals.md) |
| Lighthouse / accessibility          | Local production build: sign-in perf 100, a11y 100; board perf 100, a11y 100 (LCP 1660 ms, CLS 0.001, TBT 12 ms). axe (wcag2a, 2aa, 21aa) on 5 pages, light and dark: no serious or critical findings                                                                                                                                                                                                                                                                                                                                                |
| Realtime latency                    | Publish to frame, cross-instance path, 200 frames: p50 319 ms, p95 478 ms (target p95 1 s). Deployed, by hand, 15 moves through the Vercel CLI: p50 107 ms, p95 402 ms                                                                                                                                                                                                                                                                                                                                                                               |
| Webhook acknowledge                 | p95 4.6, 4.3, 3.4 ms over 100 signed deliveries x 3 runs (target 200 ms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Stripe Test Mode (2026-11-30)       | Billing contract and webhook pipeline against real Stripe test mode: 12 of 12 live tests passed, 2 consecutive runs (`pnpm test:stripe-live`; checkout session, subscription, cancel and resume, plan lift once, replayed, out-of-order and tampered webhooks). The deploy keeps the fake. [docs/billing.md](docs/billing.md)                                                                                                                                                                                                                        |
| Optimistic paint                    | p95 15 ms with the server response held 1 s (target 100 ms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| p95 NL draft latency                | Live `claude-cli` 6.86 s (82 calls); replay on the server 4.2 ms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Cost per request                    | Actual API spend $0. API-equivalent estimate, median: $0.000425 per NL draft, $0.008462 per weekly summary                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Engineering rigor in the repo: `docker-compose.yml` (local Postgres), GitHub Actions workflows [`ci.yml`](.github/workflows/ci.yml) (format check, typecheck, lint, tests with coverage floors, build, eval gate, Playwright e2e, Lighthouse) and [`e2e-soak.yml`](.github/workflows/e2e-soak.yml), Playwright e2e specs in [`apps/web/e2e`](apps/web/e2e) run against a production build, [`SECURITY.md`](SECURITY.md), [`LICENSE`](LICENSE) (MIT) and weekly grouped Dependabot updates for npm and GitHub Actions.

Limits: one held-out run per eval suite, one labeller, and the faithfulness judge is the same model family as the generator. See [docs/evals.md](docs/evals.md).

## Built with agents

TeamBoard was built with the portfolio factory: an orchestrator (Opus) delegating to role subagents defined in `.claude/agents` (architect, implementer, code-reviewer, security-reviewer, test-engineer, e2e-verifier, eval-engineer, docs-writer, release-manager, scribe). From the build log and the repository:

- The plan is 40 tasks scheduled as a 20-PR merge map (ADR-029); 32 pull requests were merged by the end of the hardening phase.
- Review loops are recorded per PR in the build log: M01, M02, M03 and M04a each took one review loop, and M05a merged on first pass. Reviews found real defects: lint-boundary bypasses, an `ai.summary` permission gap for viewers, a future-dated webhook signature that was accepted.
- v2 (MCP agents, Stripe Test Mode, agent evals) shipped as PRs #40 to #43, each by a separate implementer or eval-engineer subagent in its own worktree; reviews caught PR #42 nits (a tool missing from the bottleneck allowlist, operator settings leaking into the CLI run, token TTL) fixed in #43. A previous headless run ended before the release; this one resumed from the branch ledger.
- The human set scope and constraints (synthetic data, subscription-only AI) and approved decisions; agents wrote and reviewed the code.

Details, including what did not go well: [docs/build-log.md](docs/build-log.md) and [docs/case-study.md](docs/case-study.md).

## Run locally in under 5 minutes

**Zero-config demo (Docker and Node only, no API keys, replay mode):**

```bash
pnpm demo        # or: node scripts/demo.mjs
```

It installs dependencies, starts Postgres with Docker Compose, builds the shared package, migrates, creates the non-owner app role, seeds the synthetic data, builds the app and serves the production build on http://localhost:3000 with replay AI, fake billing and one-click demo sign-in. Secrets are generated per run and nothing is written to `.env`. If port 5432 or 3000 is taken, set `PG_PORT` or `DEMO_PORT` (for example `PG_PORT=5439 DEMO_PORT=3055 pnpm demo`). Stop the database with `docker compose down`. Verified in a clean copy of the repository on 2026-11-30: `/api/health` returned `{"db":"ok","rls":"enforced"}` and the sign-in page returned 200.

60-second walkthrough (Playwright video, 1360x820, about 5.2 MB): [docs/walkthrough.webm](docs/walkthrough.webm). To re-record the GIF and the video against a freshly seeded running demo: `pnpm exec playwright install chromium`, then `DEMO_URL=http://localhost:3000 pnpm demo:media` (pure JavaScript GIF encoding with pinned devDependencies, no ffmpeg).

**Development setup.** Requirements: Node 22.12+, pnpm 12, Docker. Verified in a clean worktree on 2026-11-30 (`pnpm setup` output, `/api/health` returned `{"db":"ok","rls":"enforced"}`, sign-in page 200). One `.env` at the root configures the app, drizzle-kit and the seed script.

```bash
pnpm install
docker compose up -d --wait db
cp .env.example .env && sed -i.bak -e 's#^DATABASE_URL=$#DATABASE_URL=postgres://teamboard:teamboard@localhost:5432/teamboard#' -e 's#^DATABASE_URL_APP=$#DATABASE_URL_APP=postgres://teamboard_app:teamboard_app@localhost:5432/teamboard#' -e 's#^DEMO_MODE=false#DEMO_MODE=true#' .env && rm .env.bak
pnpm setup   # fills local secrets, builds shared, migrates, creates the app role, seeds
pnpm dev     # http://localhost:3000, one-click demo sign-in on the sign-in page
```

If port 5432 is taken, set `PG_PORT` for Docker and use the same port in the two URLs. Checks: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` (database tests need `DATABASE_URL_TEST`, a local Postgres only). Evals: `pnpm evals:check`.

## Trade-offs and what I would do next

- The public demo is shared: the seeded organizations are locked against deletion and membership changes, but tasks are writable by any visitor and there is no scheduled reset ([ADR-049](docs/decisions.md)).
- Triage, bottlenecks, digest and summary on the demo are recorded runs on the seeded data; the answer does not follow later edits, and the UI says so.
- The deploy replays AI recordings, so it shows the UI and validation paths, not live model quality; live quality is only in the evals, which are small and single-labeller.
- Fake billing exercises the real webhook pipeline but not Stripe's network behaviour; Stripe test mode was only run locally.
- `pg-tail` realtime is dominated by its 500 ms poll on the cross-instance path. A pub/sub transport behind `RealtimeTransport` would cut that.
- Not done: deleting a task, and renaming or archiving a board from the UI (the board endpoints exist); rate limits on billing endpoints, draining only one organization's queue in `retryJobs`; the soak workflow has not been run in GitHub Actions.
- Latency figures are laptop numbers; deployed latency was measured by hand once, from outside the browser.

## Pull request history

The written trail of every merged pull request is in [docs/pr-history.md](docs/pr-history.md).

## Author

**Juan Escobar**

- Portfolio: https://juanescobar.vercel.app
- GitHub: https://github.com/juanescobarSV
- LinkedIn: https://www.linkedin.com/in/juanescobarsv/
- Other projects (all public):
  - https://github.com/juanescobarsv/agent-orchestrator
  - [pr-review-copilot](https://github.com/juanescobarsv/pr-review-copilot): a pull request reviewer on the Claude Agent SDK and a Model Context Protocol (MCP) server, with a measured eval suite.
  - [churn-radar](https://github.com/juanescobarsv/churn-radar): churn risk scoring and plain-language questions over synthetic support tickets, with hybrid retrieval, reranking and cited answers.
  - https://github.com/juanescobarsv/field-copilot-mobile
  - https://github.com/juanescobarsv/mcp-gateway
  - https://github.com/juanescobarsv/storefront-fake-checkout
  - https://github.com/juanescobarsv/validated-todo-list
  - https://github.com/juanescobarsv/rick-and-morty-registry
  - https://github.com/juanescobarsv/kanban-graphql-board
