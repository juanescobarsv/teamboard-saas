# Pull request history

This repository was rebuilt from a cleaned copy of its Git history. The original pull request pages live in a private archive, so this file keeps the written trail: one entry per merged pull request, in order, with the stated reason for the change.

Merged pull requests: 43. Dependabot updates are left out.

## #1 feat: database runtime, schema with RLS, CI Postgres (M01: T01+T02) (2026-11-29)

M01 = T01 + T02. Postgres runtime over node-postgres as the non-owner `teamboard_app` role, migration pipeline (custom SQL 0000 role + `app_org()`, generated 0001 schema, custom 0002 grants + `app_resolve_billing_org`), every table in architecture section 4 with RLS, the Vitest DB harness, lazy Zod env, `/api/health`,...

## #2 feat(ui): Precision Console primitives and gallery (M04a: T07) (2026-11-29)

T07 UI primitives in the Precision Console system (dark-first, full light theme), plus the dev gallery at `/dev/ui` (404 unless `NODE_ENV=development` or `DEMO_MODE=true`). Merge-map note: ships alone as M04a; T08 follows as M04b (needs T06). No dependencies added: Dialog focus trap, Toast and the small inline icon...

## #3 feat: auth server and endpoint kit (M02: T03+T04) (2026-11-29)

M02 = T03 (auth server, permission matrix, OrgContext) + T04 (endpoint kit, logging, import boundaries). **ADR-014 deviation check: the transaction-bound adapter WORKED** in better-auth 1.7.28 (a Proxy over the Drizzle handle resolving to the AsyncLocalStorage transaction). The ADR-014 fallback was not needed. ADR-031...

## #4 feat: deterministic seed and pnpm setup (M05a: T09) (2026-11-29)

Deterministic seed (`seed(db, { referenceDate, rngSeed })`), host guard, and `pnpm setup` (T09). No schema, package.json or lockfile changes. - `apps/web/src/db/seed/{index,content,billing,rng,guard,setup-env}.ts`: seed builds all rows in memory (seeded mulberry32 RNG, every date an offset from `referenceDate`), then...

## #5 feat: inventory and tenant suites, audit/limits kit, organization endpoints (M03: T05+T06) (2026-11-29)

T05 and T06 in one PR (ADR-029). Inventory, isolation and permission suites over a two-organization world with real sessions; `writeAudit`, `assertWithinLimit`, `consumeAiAction`, `rateLimit`, `systemOrgContext`; the five `org.*` endpoints. Health and the Better Auth handler are now registered `defineRoute`s...

## #6 feat: board core in shared (M08a: T14) (2026-11-29)

Pure-TS board core in `packages/shared/src/board/**` (the `@teamboard/shared/board` export already pointed at `board/index`): `BoardEventSchema`, `applyEvent`, `keyBetween`, `SyncEngine`. No DOM/Node deps, no new dependencies (uses the existing `fractional-indexing` and `zod`). - [x] 1. `BoardEventSchema`:...

## #7 feat: realtime transport and events route (M11a: T17) (2026-11-29)

- `RealtimeTransport { publish(boardId, seq); subscribe(boardId, onHint): () => void }` with `MemoryTransport` and `PgTailTransport` (`server/realtime/*`), plus `getTransport()` / `publishBoardEvent(boardId, seq)` for T20. - `GET /api/boards/:boardId/events?after=N` via `defineRoute` (`realtime.events`, `board:read`):...

## #8 feat: members and invitations endpoints (M06a: T12) (2026-11-30)

Nine endpoints (`members.list`, `invitations.list`, `members.invite`, `invitations.revoke`, `invitations.get`, `invitations.accept`, `members.remove`, `members.leave`, `members.changeRole`), `EmailProvider` (`outbox`), outbox writer, member/invitation helpers in `server/auth/organizations.ts`, server actions, cases,...

## #9 feat(shell): app shell, theme, badges, command bus, shortcut registry (M04b: T08) (2026-11-29)

App shell (T08): 208px sidebar collapsing to a top bar below 768px, role-filtered nav, environment badges on every page, cookie theme applied server-side, `(app)` layout guards and plan badge from `org.current`, command bus and shortcut registry, palette mount stub. Dev harness `/dev/shell` (gated like `/dev/ui`) for...

## #10 feat: LLM core, claude-cli provider and record script (M10: T16+T23) (2026-11-30)

T16: `LlmProvider` (fake, replay), `authorizeAiCall` (monthly quota + daily guard, atomic), `recordAiCall`, dated price table, OTel spans, shared `TaskDraftSchema` / `SummaryItemSchema`, `AI_PROVIDER` selection. T23: `claude-cli` provider (stub-tested) and `pnpm evals:record`. - [x] T16.1 `generate`/`stream`;...

## #11 feat: billing provider, fake provider and webhook pipeline (M09: T15+T21) (2026-11-29)

- T15: `BillingProvider` interface, fake provider (state in `fake_billing_objects`, Stripe-shaped events, signed in process, 0 network calls), `planFromSubscription` (ADR-020) in `packages/shared/src/billing.ts`, seed aligned (`cus_seed_<org>`, `sub_seed_acme`). `stripe` slot throws `unavailable` until T31. - T21:...

## #12 feat(evals): eval datasets v1 (M16a: T19) (2026-11-29)

Eval datasets v1 for the NL task creation and weekly summary evals (plan T19). The T26 runner consumes these files. The weekly cases are derived from the pure seed generator, so they match `pnpm db:seed` exactly. - `apps/web/evals/dataset.ts`: Zod schemas (`NlCase`, `WeeklyCase`, `BoardContext`, `Marker`),...

## #13 feat(realtime): realtime client and useBoardSync (M08b: T27) (2026-11-30)

Framework-free `RealtimeClient` (lib/realtime-client.ts) and `useBoardSync` hook. Maps persisted log rows to `BoardEvent` via Zod; malformed frames are ignored. No dependency or frozen-file changes. - [x] Connects with after=seq, feeds SyncEngine - [x] bye reconnects at once; backoff 250ms-5s with jitter; 3 failures...

## #14 feat: boards and task endpoints, boards page (M07: T13+T20) (2026-11-30)

- T13: boards endpoints (list, create, rename, archive), `/boards` page, `BoardList`, `NewBoardDialog`. - T20: task endpoints (snapshot, create, update, move) with per-board `seq` under the board row lock, idempotent `mutationId`, optimistic `expectedVersion`. - Kit change (minimal, called out):...

## #15 feat: auth pages, org switcher, demo sign-in, e2e harness (M05: T10+T11) (2026-11-30)

- T10: sign-in, sign-up, onboarding, org switcher and sign out; demo sign-in Better Auth plugin (only registered and allowlisted with DEMO_MODE; seed-manifest emails only, else 404; rate limited); synthetic-data notice on auth pages; designed error and rate-limited states. - T11: Playwright harness on a production...

## #16 feat: members page and accept-invite page (M06b: T22) (2026-11-30)

Members page and accept-invite page (T22), plus return-URL support in sign-in and sign-up. - [x] 1. Members table, role select and remove gated by `can()` (component test over all 4 roles) - [x] 2. Invitations panel: email, role, expiry, "Not sent, copy link", copy link, revoke - [x] 3. Invite form with seat meter,...

## #17 feat: audit log page and board activity feed (M12: T18) (2026-11-30)

T18 only. T28 (board page) is split into a follow-up PR because T18+T28 would exceed ~700 hand-written lines (T18 is ~560). - `audit.list` (owner/admin): keyset pagination on (created_at, id), 50 per page, opaque cursor, cursor timestamp read as Postgres text so microseconds are preserved. - `audit.boardActivity`...

## #18 feat: NL task draft and weekly summary server (M13: T24+T25) (2026-11-30)

- T24: \`ai.draftTask({boardId, sentence})\` server action. Prompt holds column/member aliases and today's date only (test asserts no DB ID). Output validated with \`TaskDraftSchema\`; unknown aliases dropped into \`unresolved\`; one repair retry then plain draft (\`fallback: true\`). Replay miss returns a plain draft...

## #19 feat(evals): eval runner and score gate (M16b: T26) (2026-11-30)

T26: the eval runner and score gate. No scores are published here; the product subject (T24 NL draft, T25 weekly summary) is not on main yet, so live and replay runs answer `unavailable` until M13 fills the slot. T33 records, runs held-out and writes `docs/evals.md`. - `pnpm evals --suite nl|summary|injection --split...

## #20 feat: billing endpoints, page, fake checkout, Stripe provider and contract tests (M14: T29+T31) (2026-11-30)

- T29: eight `billing.*` endpoints (overview, startCheckout, completeFakeCheckout, cancel, resume, listEvents, redeliver, retryJobs), server actions, `/billing` page (plan, usage meters, events table, Redeliver, Retry) and the fake checkout page `/billing/checkout/[sessionId]` (polls `billing.overview` until Pro, then...

## #21 test(realtime): convergence suite and transport latency (M11b: T32) (2026-11-30)

T32: convergence suite and transport latency measurement. Test-only change; no production code, schema, `package.json` or lockfile edits. - `apps/web/src/server/realtime/__suites__/convergence.test.ts`: two `SyncEngine` clients, each fed by mutation results and by its own real SSE tail (`createEventStream`), against...

## #22 test(billing): webhook suites for idempotency, ordering, tamper and latency (M15: T30) (2026-11-30)

T30: webhook suites in `apps/web/src/server/billing/__suites__/` (idempotency, ordering, tamper, latency, plus `support.ts`) and the recorded sequence `apps/web/fixtures/billing/sequences/lifecycle.json`. Acceptance, from `docs/plan.md`: 1. Each of the six handled types delivered 3 times: one event row, one job, one...

## #23 feat: command palette and shortcut help (M18a: T34) (2026-11-30)

Replaces the palette mount stub. Cmd/Ctrl+K opens a cmdk palette over the command bus; `?` opens shortcut help from the registry. Dynamic commands (boards, other orgs) are fed by a Suspense-wrapped server component so the shell never waits. No new deps or endpoints (cmdk was already declared). - [x] Cmd/Ctrl+K opens;...

## #24 feat: board page with live updates (M12b: T28) (2026-11-30)

Board page at `/boards/[boardId]`: server snapshot, `BoardStore` (SyncEngine via `useSyncExternalStore`), columns, cards, connection status, `ActivityFeed`, stubs for T35/T36. No new dependencies. - [x] 1. Server awaits `tasks.snapshot`; unknown/foreign board renders 404; server HTML has all columns and cards...

## #25 feat(evals): recordings, judged held-out run, evals.md, CI evals job (M17: T33) (2026-11-30)

T33: real held-out scores through `claude-cli`, recordings, `docs/evals.md`, and a CI `evals` job. Every PRD AI target is met on the held-out split (2026-11-30, `claude-haiku-5-5` for NL, `claude-sonnet-5-5` for summary and judge, dataset v1 `2379876c…`). Limits: synthetic data, one labeller, same-family judge (stated...

## #26 feat: task dialog, optimistic edit, drag and drop, keyboard moves (M19: T35+T36) (2026-11-30)

T35 + T36 in one PR (about 550 production lines plus tests; the two share `board.tsx`, so splitting would not have shrunk review). - Task dialog (create/edit), `New task` button, `c` shortcut, `Create task` command; viewers get no button and `c` says "Viewers cannot create tasks". - Optimistic: the card paints before...

## #27 feat: AI task draft dialog and weekly summary page (M18b: T37) (2026-11-30)

AI UI for T37: lazy NL draft dialog on the board and the weekly summary page. - `components/ai/`: NlDraftDialog, SummaryView, SafeText, FailureNotice, AiHost (commands). - Confirm creates the task only via `BoardStore.dispatch` (-> `tasks.create`); test asserts the action call. - New `ai.usage` query + cases...

## #28 test(e2e): org, invitation, rbac and isolation flow (M20a: T38) (2026-11-30)

T38, PRD flow 1: `apps/web/e2e/org-rbac.spec.ts` with `e2e/helpers/org-rbac.ts`. No product code, schema, package or lockfile changes. 1. A signs up, creates an organization and a board, invites B as member and copies the link (read back from the clipboard). 2. B opens the link signed out, signs up with the prefilled...

## #29 test(e2e): billing limits, upgrade, webhook dedupe and AI meter (M20c: T40) (2026-11-30)

PRD flow 3 e2e (`billing-limits.spec.ts`, T40) plus one small product fix the spec exposed. - Seeded Globex owner (Free): Boards 2 / 2, AI actions 10 / 10; "New board" is disabled with the upgrade prompt. - Upgrade, pay on the fake checkout: plan becomes Pro (2 / 20, 10 / 500) once the webhook is processed; a third...

## #30 test(e2e): realtime board flow and latency spec (M20b: T39) (2026-11-30)

e2e flow 2 for T39 (M20b): `realtime-board.spec.ts` (4 tests, two seeded Acme members on "Q4 Launch") and the opt-in `realtime-latency.perf.spec.ts`. 1. Create with `c`, then pointer-drag to another column: the other session sees both without a reload (CI bound 3 s, time logged). 2. Optimistic paint: with server...

## #31 feat(ui): lighthouse CI, axe e2e, states, budget guard checks (H1-H4) (2026-11-30)

Harden H1-H4 (UI). Details in docs/build-log.md ("Harden H1-H4"). - H1: `lighthouse` CI job + `e2e/lighthouse.perf.spec.ts` (mobile, prod build, signed-in board). Local: perf 100/100, a11y 100/100, LCP 757/1660 ms, CLS 0/0.001, TBT 8/12 ms. - H2: `e2e/a11y.spec.ts` axe on sign-in, board, members, billing, audit, light...

## #32 test: coverage floors, e2e soak workflow and measurements (H5-H7) (2026-11-30)

Harden H5, H6, H7. Test and docs only; no product or UI code changed. - H6: Vitest floors of 80% (lines, statements, functions, branches) on permissions, plan limits, ordering, reducer, AI schemas (shared); `kit/limits`, webhook handler, AI validators (web, per file); tenant-scoped repository (`server/repo/**`, per...

## #33 docs: ship build-log entry (v1.0.0) (2026-11-30)

Build-log entry for the production deploy and smoke results.

## #34 docs: README, case study (final) (2026-11-30)

- README rewritten from the factory template: private-repo and Vercel-auth notice, plain labels that data, billing and AI replay are synthetic or fake, Mermaid architecture embedded, product decisions, Quality table, Built with agents. - Tenant isolation matrix: real output of the isolation suite (36 endpoints, app...

## #35 fix(ci): stabilise lighthouse board TBT (H1) (2026-11-30)

CI `lighthouse` failed on board TBT 211-324 ms (budget 200) on every recent run, including docs-only PRs. Budgets are unchanged; no retries. - Not app code: dnd-kit and cmdk are already lazy; board first load is react-dom hydration (a 234 KB framework chunk). - Local production build: board TBT 0-24 ms. CI: 42-360 ms...

## #36 docs: retro (2026-11-30)

Retro for v1.0.0.

## #37 docs: README and discoverability polish (v1.0.1) (2026-11-30)

Docs and assets only; no behaviour or API change. README rewritten to the factory template with inline Mermaid data-flow diagram, key decisions, alt text, demo GIF and 60 s walkthrough (Playwright, pinned devDependencies), zero-config `pnpm demo` (verified in a clean clone), LICENSE, SECURITY.md, Dependabot, llms.txt,...

## #40 test(billing): run the BillingProvider contract against Stripe Test Mode (v2) (2026-11-30)

Run the BillingProvider contract and webhook pipeline against real Stripe Test Mode, locally, so the adapter is proven beyond a mocked SDK.

## #41 feat(mcp): read-only tenant-scoped MCP server (v2) (2026-11-30)

Give the next AI-features task a read-only, tenant-scoped MCP server so agents read board data without any path to another organization.

## #42 feat(ai): triage, bottlenecks and audit digest agents on the MCP server (v2-ai-triage) (2026-11-30)

Add three AI features on the read-only MCP server: backlog triage, bottleneck detection and a weekly audit summary, with nothing applied without per-suggestion human approval.

## #43 feat(evals): agent evals with real claude-cli scores for triage, bottlenecks and digest (v2) (2026-11-30)

Goal: measure the three v2 agents (backlog triage, sprint bottlenecks, audit digest) with real claude-cli runs, tune them on dev only, and publish held-out scores that CI can check without a model.

## #44 docs: README and release notes (v1.1.0) (2026-11-30)

Goal: ship v1.1.0 with the v2 MCP agents and Stripe Test Mode documented.

## #45 fix(e2e): AI meter seeded in the current month, exact triage button (2026-12-01)

Restore the `e2e` job on main (run 46453702666). It fails since 2026-12-01 UTC: `billing-limits` reads the AI meter as `0 / 10`.
