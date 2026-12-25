# Build log

## 2026-11-29 Stage A: scaffold (/scaffold-project prds/03-teamboard-saas.md)

- PRD: architect expanded the starter PRD into the full template (A1-A12), status ready, copied to docs/prd.md.
- Repo: pnpm + Turborepo monorepo (apps/web Next.js 16.4.6, packages/shared with plan limits), based on the churn-radar scaffold. Agents, the build skill and GitHub templates copied from the factory. Precision Console: docs/design.md + apps/web/src/app/tokens.css, Geist via next/font.
- Env: .env.example committed; ANTHROPIC_API_KEY_DEMO injected; Neon project created (DATABASE_URL in .env, never printed); BETTER_AUTH_SECRET generated locally.
- Vercel: project created and linked, rootDirectory apps/web, protection all, env vars added, scaffold deployed; verify-private PASS (302 to Vercel login) on production and deployment URLs.
- Models: orchestrator Opus; architect (fable) per .claude/agents.

## 2026-11-29 Stage B: plan (/build-project)

- Architect wrote docs/architecture.md, docs/plan.md (40 tasks, self-critique included) and ADR-012..028. Attempts 1-6 of the supervised headless run ended on the 5-hour usage limit before anything was committed; attempt 7 committed the plan.
- Scheduling: the 20-PR merge map (ADR-029). Foundation = M01-M05 sequential; fan-out waves follow the DAG.
- T12: nine members/invitations endpoints; invites rate limited on the invite transaction (own-connection counter starves a size-5 pool under a 20-way race); membership changes serialize on the organization row lock and re-read the caller role under it; `member.create` stays pending (invites use `invitation.create`).

### Branch ledger

| PR group | Tasks   | Branch             | PR        | Status                                                                  |
| -------- | ------- | ------------------ | --------- | ----------------------------------------------------------------------- |
| M01      | T01+T02 | task/m01-db-schema | in review | DB runtime, app role, migrations, schema with RLS, harness, CI Postgres |

- M01: all architecture section 7 dependencies and scripts declared; `@better-auth/cli` not installed (registry returned 403 for its pinned better-auth 1.4); `schema/auth.ts` is hand-written to the CLI's Drizzle shape.
  | M01 | T01+T02 | task/m01-db-schema | #1 | merged (1 review loop; ~1.7k lines hand-written, over the ADR-029 estimate) |

### M02 (T03 + T04): auth server and endpoint kit

- T03: permission matrix and error codes in `packages/shared` (subpath exports map declared for all seven subpaths), Better Auth config with roles generated from the matrix, transaction-bound adapter (worked, no fallback), branded `OrgContext`, HTTP allowlist, DB rate limit.
- T04: `defineAction`/`defineQuery`/`defineRoute`, registry, JSON invocation log, ESLint import boundaries proven by fixture tests.
  | M04a | T07 | task/m04a-ui-primitives | #2 | merged (1 review loop: StatusBadge AA contrast; ~1k lines) |
  | M02 | T03+T04 | task/m02-auth-kit | #3 | merged (1 review loop: lint-boundary bypasses, runtime app-role check, branded OrgContext; ~2k additions) |

### M03 (T05 + T06): suites, kit helpers, organization endpoints

- T05: endpoint inventory (fake-registry proofs of each failure mode), isolation suite (app role and owner role), permission suite (4 roles x org endpoints, anonymous, public route checks), harness world with real Better Auth sessions; health and the auth handler are registered `defineRoute`s.
- T06: `writeAudit`, `assertWithinLimit`, `consumeAiAction`, `rateLimit`, `systemOrgContext`/`enterOrg`; `org.current/listMine/create/setActive/delete`. A relative `./system-context` import slipped past the lint pattern; fixed with a fixture.
  | M05a | T09 | task/m05a-seed | #4 | merged (approved first pass) |
  | M03 | T05+T06 | task/m03-suites-org | #5 | merged (1 review loop: inventory scan bypasses; OrgContext brand now enforced at runtime via WeakSet) |

### M09 (T15 + T21): billing provider and webhook pipeline

- T15: `BillingProvider` interface, fake provider over `fake_billing_objects` (control surface: `completeCheckout`, `failPayment`, `recoverPayment`, `deleteSubscription`, `redeliver`, `replaySequence`), signing helpers, `planFromSubscription` (ADR-020) and the seed's fake customer and `sub_seed_acme`. The `stripe` slot answers `unavailable` until T31.
- T21: `handleWebhookRequest` (verify raw body, resolve organization, upsert event and job in one transaction, 200), job runner (SKIP LOCKED, backoff, stale-lock reclaim, `after()`), processor (advisory lock, re-fetch, state-change-only write and audit). The processor picks the customer's current subscription (live, then newest) from the event's and the row's subscription, so any delivery order ends in the same state.

### M07 (T13 + T20): boards and task endpoints

- T13: `boards.list|create|rename|archive` (limit checked in the creating transaction under the subscription lock; four default columns, last `is_done`; audit `board.created|renamed|archived`), `/boards` page with usage meter, upgrade prompt, loading and error states. Screenshots at 390 and 1360 are not captured in this PR (no browser in the agent run); the orchestrator or e2e task should add them.
- T20: `tasks.snapshot|create|update|move`: board row lock, `seq = last_seq + 1`, task write with `version + 1`, one `board_events` row and one audit row per mutation; `mutationId` makes replays return the stored event; stale `expectedVersion` writes nothing. Kit change: `HandlerMeta.afterCommit(fn)` so `publishBoardEvent` runs only after the transaction commits. Snapshot is one consistent read via `FOR SHARE` on the board row.

### M05b (T10 + T11): auth pages and e2e harness

- T10: sign-in, sign-up, onboarding and org switcher; demo sign-in plugin (`server/auth/demo-plugin.ts`) registered and allowlisted only with `DEMO_MODE`, seed-manifest emails only, rate limited. Onboarding lives at `app/onboarding` (outside `(app)`, whose layout redirects org-less users there, so inside it would loop). Sign-up now shares the `AUTH_RATE_LIMIT_SIGN_IN_MAX` env.
- T11: Playwright runs a production build against a dedicated `teamboard_e2e` database recreated from `DATABASE_URL_TEST`; fixtures `sessions(n)`, `demoSignIn`, `signUp`; CI job `e2e`.

### M15 (T30): webhook suites

- T30: `server/billing/__suites__/{idempotency,ordering,tamper,latency}.test.ts` with a shared `support.ts` and the recorded provider sequence `apps/web/fixtures/billing/sequences/lifecycle.json` (checkout, cancel at period end, failed payment, deletion: the 7 events of the plan). Idempotency: each of the six types delivered 3 times, 10 parallel deliveries, two runners on one job, crash after the state write at three points (audit row, event marked processed, job marked done) rolled back by a trigger with the retry applying once. Ordering: 24 seeded shuffles (a provider that advances between deliveries, with late deliveries and varied drain timing) end in one `subscriptions` row. Tamper: 100% of 31 mutations x 6 types rejected with 400 and nothing persisted, through the route handler and the direct call. Latency: p95 of the acknowledge path measured over 100 signed deliveries and printed on every run; asserted only under 1.5 s (handoff rule), reported against the 200 ms target and the 600 ms CI bound.
- Two product bugs found and fixed in this PR (see ADR-034): a signature dated in the future was accepted, and overlapping drains could exhaust the pool and hang the processor.

### M12a (T18): audit log and board activity

- T18: `audit.list` (owner, admin; keyset on (`created_at`, `id`) read as Postgres text so microseconds survive; 50 per page; opaque base64url cursor) and `audit.boardActivity` (board:read, latest 50, 404 for a foreign board). Owner-role `invitation.created` rows lose `targetId` for non-owners (it is the accept capability); no `email_outbox` reader exists yet. `/audit` page 404s for member and viewer; `ActivityFeed` exported for the board page. `loadSnapshot` action added to `_actions/tasks.ts` for T28. Screenshots not captured (no browser in the agent run). T28 is split into its own follow-up PR (size).

### M06b (T22): members page and accept-invite page

- `/members` (member table, role select, remove, invitations panel with copy link, invite form with seat meter and upgrade prompt, leave, owner-only delete with typed name) and `/accept-invite/[id]`. Every control is gated by `can()`; invitations are not requested without `invitation:read`, and the server already hides owner-role invitation IDs from non-owners. Sign-in and sign-up take `next` (invitation paths only) and `email`. The copied link carries `?email=` as a prefill hint only. Not done: screenshots and an e2e spec (T38 owns org-rbac).

### M11b (T32): convergence suite and transport latency

- Suite (`server/realtime/__suites__/convergence.test.ts`): two `SyncEngine` clients, each fed by mutation results and by its own real SSE tail (`createEventStream`), against the real `tasks.*` endpoints on Postgres. A fault-injecting wrapper drops (35%), duplicates (25%) and delays hints; clients disconnect and reconnect at random; lost responses are retried with the same `mutationId`; every ninth step is a same-task conflict that returns `stale`. 200 mutations per run, 5 seeds, for two setups: one shared `memory` transport, and two `pg-tail` instances with no shared memory (publishes land on instance A only, client 2 listens on B, no stream poll and no `bye` reconnect, so the transport is the only wake-up).
- Asserted after quiescence: both clients deep-equal the server snapshot; per client every `seq` applied exactly once (0 lost, 0 duplicated) while duplicates were really delivered; the log is contiguous with no repeated `mutation_id`; replaying the persisted log, each event twice, reproduces the snapshot; no timer or subscription is left behind. Convergence is awaited with a 45 s ceiling, never a tight timing assert. Sanity check done by hand: pointing client 2 at a transport that never hints makes the pg-tail scenario time out.
- `pnpm measure:realtime` (`scripts/measure-realtime.ts`): recreates `teamboard_measure` on the local `DATABASE_URL_TEST` server, starts `next start` on it, holds the real SSE stream open and commits 200 `tasks.update` mutations from a second process; the sample is `publish` (stamped after commit) to frame arrival. Local run on a production build, server poll 500 ms: 200/200 frames, p50 314 ms, p95 483 ms, max 497 ms (budget 1000 ms). This is the cross-instance `pg-tail` path, so it is the pessimistic number; the browser number is T39.
- Helpers `lib/sse-frames.ts` and `lib/latency-stats.ts` carry their own unit tests.

### M13 (T24 + T25): AI server endpoints

- T24: `ai.draftTask` (NL task draft; `ai:use` declared, `task:create` checked in the handler; quota charged inside a savepoint so a yield-nothing call is refunded). T25: `ai.summary` NDJSON weekly summary (counts from SQL, validated items only, no-activity short circuit, replay miss is 404 with refund).
- Security review fix: `ai.summary` also checks `ai:use` before loading input (viewers hold `board:read` but not `ai:use`); DB test pins viewer 403 with `usage_counters` and `ai_calls` untouched. The daily guard is not refunded by the savepoint (own connection); comment corrected.

### M14 (T29 + T31): billing endpoints, page, fake checkout, Stripe provider, contract tests

- T29: `billing.overview|startCheckout|completeFakeCheckout|cancel|resume|listEvents|redeliver|retryJobs` (reads `billing:read`, mutations `billing:manage`), `/billing` page (plan, usage meters, events table with Redeliver and Retry) and the fake checkout page that polls the overview until Pro. Customer mapping is written before the session; a foreign session is 404. Cancel and resume go through the provider and its webhook; audit rows for checkout, cancel and resume. Seats are counted on the handler's own transaction (no nested transactions, tested with 6 concurrent overview calls).
- T31: `StripeBillingProvider` (official SDK, idempotency keys on create, organization ID in metadata, one-live-subscription guard, error mapping). `parseEnv` requires all three Stripe variables and refuses live keys. Contract suite 6 of 6 against transcribed fixtures (`fixtures/stripe/README.md`); the fake's builders use value-level `satisfies DeepPartial<Stripe.X>`, so a wrong value type fails `tsc`.
- Not done: rate limits on billing endpoints, a bounded pool wait in `getDbHandle()`, a queue scoped to one organization for `retryJobs`.

### M18a (T34): command palette and shortcut help

- `PaletteMount` (Cmd/Ctrl+K, `?`) lists bus commands via `useCommands(role)`; cmdk is loaded with `React.lazy` on first open (source test pins it). Static: theme, sign out. Dynamic: `PaletteData` (server, Suspense) feeds boards (`boards.list`) and other orgs (`org.listMine` + `org.setActive`) into the bus. No new endpoints or dependencies.
- Screenshots light/dark not captured (no browser in the agent session); to be taken in e2e (T39).

### M16b (T26): eval runner and score gate

- `pnpm evals --suite nl|summary|injection --split dev|heldout --provider claude-cli|replay|fake [--limit N] [--out DIR] [--no-judge]`; `pnpm evals:check` (passes with warnings while `REQUIRED` is false and nothing is committed; a committed miss or stale hash fails).
- Scorers: schema-valid rate, per-field and overall exact match, invented assignees, unresolved-flag rate, citation validity, injection markers (followed, leak, outside IDs), sonnet faithfulness judge; latency p50/p95 and median cost per run. Evals tests are their own Vitest project (`evals/vitest.config.ts`) inside `pnpm test`.
- Review fix: `evals:check` fails any compared run with `errors > 0`, required or not (errored injection cases scored as passes).
- Product subject wired after T24/T25 merged (`evals/runner/product.ts`); no scores yet: T33 records, runs held-out, publishes `docs/evals.md` and adds the CI job.

## M12b: T28 board page

- `/boards/[boardId]`: server component awaits `tasks.snapshot` (plus `audit.boardActivity` and `members.list` for names); not_found/forbidden render the 404 page. `Board` (client) builds a `BoardStore` once via `useState`, binds it with `useSyncExternalStore`, runs `useBoardSync`, and redirects to `/boards` with an error toast on `access_lost`.
- `board-store.ts` dispatches optimistic mutations through the task actions (update/move derive `expectedVersion` and neighbours from the engine; a refused or thrown action calls `engine.reject`). Rename has no action yet and rolls back as `invalid_input`.
- Cards: title, assignee, priority icon plus label, due date in Geist Mono (string-formatted, no timezone, so SSR matches the client). Connection status is icon plus label. Stubs `Toolbar`, `TaskDialogHost`/`openTaskDialog`, `DndLayer` are in place for T35 and T36.
- Screenshots (light/dark at 390 and 1360) in `docs/screenshots/board-*.png`, captured by `CAPTURE_SCREENSHOTS=1 pnpm exec playwright test board-page`. `useBoardSync` now starts as "catching-up" (not "offline") so the first paint is not a false alarm; the e2e waits for "Live".

### M17 (T33): recordings, judged eval run, docs/evals.md, CI evals job

- Held-out runs through `claude-cli` on 2026-11-30 (haiku 5.5 for NL, sonnet 5.5 for summary and judge), all PRD AI targets met: NL field match 0.997, schema-valid 100%, 0 invented assignees, unresolved flagged 0.947; summary faithfulness 0.988, citations 100%; injection 0/0/0; NL live p95 6.86 s; median cost $0.000425 (NL) and $0.008462 (summary). Details and limits in `docs/evals.md`.
- Prompts tuned on dev only (NL date rules, weekday step; summary facts-only rules). Eval recordings (133) under `fixtures/llm/replay/evals/`; 16 demo recordings (6 curated sentences per org, 4 seeded weeks) with `CURATED_SENTENCES` updated. Price table verified and runs re-priced from recorded usage. CI job `evals`: `evals:check` (now required) and the replay test.
- Out of scope, for T37: the app's summary replay hits only when `loadSummaryInput` uses the seed reference instant as `now` in replay mode.

## M19: T35 + T36 task dialog, drag and drop, keyboard

- `TaskDialogHost` (create/edit, Zod-validated, only changed fields sent) and `Toolbar` replace the stubs; `c` and the "Create task" command register; every rollback toasts its own `ROLLBACK_MESSAGES` text and `stale` reloads the snapshot (`resetTo`).
- `DndLayer` keeps arrow-key focus and `Alt+Shift+Arrow` moves for all roles/movers; dnd-kit (`dnd-kit-layer.tsx`) is a dynamic import rendered only for `task:move` roles, and only after hydration so it never enters the streamed HTML.
- Store change: writes to one task are sent one at a time (a second write sent before the first confirmed was `stale` against it). `shortcuts.ts`: `run` may return `false` to keep the browser default (arrow keys).
- e2e `task-interactions.spec.ts`; screenshots `docs/screenshots/task-dialog-*.png`.

### M18b (T37): AI UI

| M18b | T37 | task/m18b-ai-ui | pending | NL draft dialog (lazy), weekly summary page, two palette commands |

- `components/ai/`: `NlDraftDialog` (500-char counter, "AI: replay" label with curated sentences, editable preview, unresolved fields listed and left empty, confirm only through `BoardStore.dispatch` so `tasks.create` is the single write path), `FailureNotice` for replay_miss / limit_reached (upgrade link) / daily guard / unavailable, `SummaryView` (NDJSON frames rendered as they arrive, citations link to tasks, "n references removed", truncation notice, "recording" label, usage meter), `SafeText` (no raw HTML, no images, root-relative links only).
- `AiHost` registers "Create task with AI" and "Weekly summary" (`ai:use`) on the command bus; mounted from `Board` through an optional `ai` prop, kept to one line in `board.tsx` to avoid colliding with PR #26.
- New `ai.usage` query (`server/endpoints/ai-usage.ts` plus cases): `billing.overview` is owner/admin only, and the meter is for every role that can use AI. Not covered locally: DB suites skip without Postgres in this worktree.

## M20a: T38 e2e flow 1 (org-rbac)

- `apps/web/e2e/org-rbac.spec.ts` + `e2e/helpers/org-rbac.ts`: three contexts. A signs up, creates an org and a board, invites B as member and copies the link from the clipboard; B opens it signed out, signs up with the prefilled address, accepts and lands on the board; A demotes B to viewer; B's still-open page submits a create and gets "You do not have permission to do that." with the card undone; after navigation B has no New task button and no drag handles; C (seeded Globex owner) gets the 404 page on the board URL; A's audit log lists invitation created, invitation accepted and member role changed.
- The board route streams behind `loading.tsx`, so the foreign-board response is HTTP 200 with the 404 page rendered; the spec asserts the rendered page, not the status.
- Stability: 5 serial runs, 10 parallel runs (6 workers) and the full e2e suite all passed locally against a private Postgres.

## M20c: T40 e2e flow 3 (billing-limits)

- `apps/web/e2e/billing-limits.spec.ts` + `e2e/helpers/billing-limits.ts`: seeded Globex owner on Free sees Boards 2 / 2 and AI actions 10 / 10, "New board" disabled with the upgrade prompt; Upgrade, fake checkout, plan becomes Pro (meters 2 / 20 and 10 / 500); a third board is created (3 / 20); Redeliver on one event shows the duplicate badge with plan, counts, event list and other events' deliveries unchanged; the weekly summary on Brand Refresh renders and the AI meter reads 11 / 500.
- Product fix found by the spec (T37 left it open): the replayed summary missed because the window ended at the real clock. `summaryNow()` in `ai-summary.ts` ends it at `SEED_REFERENCE_DATE` in replay mode (ADR-036), with unit tests.
- The spec starts from the seeded Free state, so it runs once per fresh database (as `playwright test` does); `--repeat-each` against one database fails by design on the second repeat.
- Stability: 5 consecutive runs passed locally against a private Postgres, and the full e2e suite (8 tests) passed.

## M20b: T39 e2e flow 2 (realtime board, latency)

- `apps/web/e2e/realtime-board.spec.ts` + `e2e/helpers/realtime.ts`, two seeded Acme members (Avery, Casey) on "Q4 Launch": (1) create with `c` then pointer-drag to another column, the other session sees both without a reload (CI bound 3 s, measured and logged); (2) with every server action delayed 1 s by route interception, the card is painted and `aria-busy` before the response is released (input-to-paint logged against the 100 ms target); (3) stale write: A's event stream is aborted (route abort plus a `visibilitychange` so the client drops the open stream), B moves the task, A drags the same task and sees "Someone else changed this first. Your change was undone.", then A shows B's move and returns to Live once the stream is unblocked; (4) Ctrl/Cmd+K, "Create task with AI", the first curated sentence, preview (title, due date, priority high, assignee unresolved so the user picks Casey), confirm: the card appears in both sessions.
- `e2e/realtime-latency.perf.spec.ts` (`@perf`): 200 key-driven moves in A, from "A sent the write" to "card in the new column in B" (one machine, one clock, so it is an upper bound on commit-to-visible). `playwright.config.ts` excludes `@perf` unless `E2E_PERF` is set; run it with `pnpm --filter @teamboard/web test:e2e:perf` after `pnpm build`. Local production build: p50 13 ms, p95 17 ms, max 24 ms (target p95 1000 ms).
- Measured locally: create to visible in B about 100 to 125 ms, drop to visible in B 20 to 36 ms, input to paint 11 to 13 ms with the response held for 1 s.
- Pointer drags are repeated (up to 4 times) until they take effect: under heavy parallel load the board shifts between measuring the handle and dropping, and a gesture that never started is not a product failure. Titles carry a random suffix because several tests write to the same seeded board.
- CI caught a timing dependency in the stale-write test: after 3 failed connections the client polls and retries the stream only every 30 s, so "back to Live" took longer than the test timeout on a slower runner. The test now asserts the "Polling" state, then returns to the tab (`visibilitychange`, which catches up and reconnects at once) and expects Live.
- Stability: `realtime-board` passed 5 serial runs plus 8 repeats at default parallelism (32 of 32); the full e2e suite passed serially with one worker like CI (12 passed, 1 skipped screenshot capture).

## Harden H1-H4: UI hardening

- H3: already had `loading.tsx` and `error.tsx` for boards, board and members. Added root `not-found.tsx`, root `error.tsx`, `opengraph-image.tsx` (synthetic-data label), and `loading.tsx` plus `error.tsx` for audit and billing.
- H2: `e2e/a11y.spec.ts` runs axe (wcag2a, 2aa, 21aa) on sign-in, board, members, billing and audit in light and dark via the theme cookie; fails on serious or critical. Found a real contrast failure: `text-critical` (danger buttons) at about 4.2:1 in both themes. Fixed by theme-specific `--color-critical` (dark `#f06b6c`, light `#c42a2b`) in `tokens.css`.
- H1: `e2e/lighthouse.perf.spec.ts` (`@perf`, `pnpm --filter @teamboard/web test:e2e:lighthouse`) drives Lighthouse (mobile preset, simulated throttling; median of 3 runs per URL, no retries, final URL asserted) through a persistent Chromium context so the board audit is signed in. CI job `lighthouse`. Local result, production build: sign-in perf 100, a11y 100, LCP 757 ms, CLS 0, TBT 8 ms; board perf 100, a11y 100, LCP 1660 ms, CLS 0.001, TBT 12 ms. New devDependency: `lighthouse`.
- H4: `e2e/budget-guard.spec.ts`. The deployed provider is replay, so the daily guard cannot trip for real; both "monthly quota exhausted" and "daily guard exhausted" are simulated at the `/api/ai/summary` boundary with the route's real error shapes. Verified in the UI: distinct messages and manual task creation in both states; replay NL draft asserted only for the daily guard. Under an exhausted monthly quota replay is refused too, since replay consumes quota (ADR-037). The NL dialog's two messages stay covered by `ai.test.tsx`.

## Harden H5-H7: soak, coverage floors, measurements

All numbers below are from real runs on one Apple-silicon laptop, production build (`next start`), Postgres 17 in Docker on localhost, replay AI, fake billing, 2026-11-30. Deployed latency is measured by hand at Ship (plan H7), not here.

- **H6 coverage floors.** `packages/shared` and `apps/web` Vitest configs now fail the run below 80% lines, statements, functions and branches: per file for permissions, plan limits, ordering, reducer and AI schemas (shared), plan-limit enforcement (`kit/limits.ts`), the webhook handler (`billing/webhook.ts`, `endpoints/billing-webhook.ts`) and the AI validators (`ai/citations.ts`, `ai/nl-create.ts`, `ai/record.ts`); over the directory for the tenant-scoped repository (`server/repo/**`). Web floors apply when `DATABASE_URL_TEST` is set (always in CI), since the database suites cover most of that code. A deliberate 99% floor failed the shared run for permissions and reducer, so the gate bites. Top-up: `server/repo/repo.db.test.ts` (foreign and unknown IDs, missing subscription means free, cursor paging, quiet-board summary, `toBoardEvent` edge cases). Web before/after: repo branches 77.6% to 82.9%, 915 to 931 tests (final `pnpm test`: web 94.3% statements, 85.3% branches, 95.3% functions, 96.9% lines; shared 97.3%, 92.0%, 98.1%, 98.9%). The branches left in `server/repo` are defensive `?? 0` and string-timestamp fallbacks a real driver never produces.
- **H7 measurements.**

  | Metric                                                                                                   | Result                                   | Target                                 |
  | -------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------- |
  | Realtime publish to frame, `pnpm measure:realtime` (pg-tail cross-instance, 500 ms poll, 200/200 frames) | p50 319 ms, p95 478 ms, max 501 ms       | p95 1 s                                |
  | Realtime write sent in A to visible in B, `test:e2e:perf` (200 moves, same machine)                      | p50 14 ms, p95 18 ms, max 34 ms          | p95 1 s                                |
  | Realtime in the soak (20 runs): create to visible in B / drop to visible in B                            | p95 77 ms (max 77) / p95 25 ms (max 29)  | 1 s                                    |
  | Webhook acknowledge, 100 signed deliveries through the route, 3 runs                                     | p95 4.6, 4.3, 3.4 ms (p50 2.4 to 2.7 ms) | p95 200 ms                             |
  | NL draft, replay provider, 50 calls, 4 runs                                                              | p95 7.0, 4.5, 5.0, 4.5 ms                | n/a (live p95 6.86 s in docs/evals.md) |
  | Optimistic paint with the server response held 1 s, 20 runs                                              | p50 13 ms, p95 15 ms, max 15 ms          | 100 ms                                 |

  Caveats: the pg-tail number is the pessimistic cross-instance path and is dominated by the poll interval (uniform over 0 to 500 ms); the same-machine e2e numbers exclude network. Webhook ack excludes the deferred processing, by design (ack first, process after).

- **H5 soak.** New manual workflow `.github/workflows/e2e-soak.yml` (`workflow_dispatch`, input `repeat`, default 20): the three flows with `--repeat-each`, `--retries 0`, one worker, one database and one server. Not run in GitHub Actions yet at the time of writing: 120 of 120 passed locally (20 repeats of org-rbac, the four realtime-board tests and billing-limits, no retries). Two things the soak found, both fixed in the specs (no product code changed):
  - Flow 3 was not repeatable (it ends on Pro with a third board). Its `beforeEach` now restores seeded Globex billing state through the owner role of the e2e database (`e2e/helpers/reset-globex-billing.ts`), so it repeats on one database instead of needing a fresh one per repeat.
  - Flow 2 failed deterministically from repeat 11 (17 of 120 failed, all pointer-drag tests): every run left cards on the seeded "Q4 Launch" board until the Backlog column (60 cards by then) outgrew the viewport. The tests now delete the cards they create (`removeCreatedTasks`).
  - Specs that write to Globex cannot run concurrently with each other, hence one worker; use a free `E2E_PORT` when several checkouts share a machine (a server on the default port was killed mid-run once by something outside this branch).

- **H1 fix: lighthouse board TBT flake.** CI lighthouse failed on board TBT 211-324 ms (200 budget); local production build shows 0-24 ms. Not heavy app code: runner CPU is about 1.5x slower by Lighthouse BenchmarkIndex and 3x slower on react-dom evaluation, amplified by the fixed 4x simulated slowdown. Fix per ADR-039 (warm-up, median of 5, host-calibrated CPU multiplier); budgets unchanged.

## Ship: production deploy (v1.0.0)

- Vercel project `teamboard-saas` (root `apps/web`), production alias https://teamboard-saas-psi.vercel.app, Deployment Protection (`ssoProtection: all`) ON. The repo stays private. `scripts/verify-private.sh`: PASS (anonymous request redirected to Vercel login).
- Neon: `teamboard_app` created by migration 0000 and given LOGIN through `pnpm db:setup-roles` (never the console); the runtime connects as `teamboard_app` through the pooled endpoint. `/api/health` returns `{"db":"ok","rls":"enforced"}`. Production seeded with `SEED_ALLOW_REMOTE=1` (synthetic data only). Env: `DATABASE_URL_APP`, `BILLING_FAKE_WEBHOOK_SECRET`, `DEMO_MODE=true`, `BILLING_PROVIDER=fake`, `AI_PROVIDER=replay`, `REALTIME_TRANSPORT=pg-tail`. A first deploy returned 503 on sign-in because `REALTIME_TRANSPORT` had been set to an invalid value; corrected and redeployed.
- Smoke test, authenticated, through `vercel curl` (no bypass secret created): demo sign-in as the Acme owner, `/boards`, Q4 Launch snapshot and a task move all succeeded.
- Realtime by hand, deployed, 15 moves: server-action response to event seen on the stream (`Accept: text/event-stream`): p50 107 ms, p95 402 ms, max 402 ms, 15 of 15 seen (target p95 1 s). Measured from outside through the Vercel CLI, so it is stream-seen minus action-response, not a browser write-to-visible time.
- Cold demo path (sign-in plus first `/boards`, including CLI overhead): about 2.5 s plus 2.7 s, under the 10 s target. Prod was re-seeded after the smoke moves.

## Docs: README, case study (final)

- README rewritten from the factory template (private and synthetic labels, verified 5-command run, product decisions, isolation matrix from the T05 suite output, Quality table from this log and docs/evals.md). `docs/case-study.md` added; `docs/evals.md` checked against the committed results (no change needed); `docs/architecture.md` header no longer says "design to be built". No demo GIF could be recorded, so `docs/demo-script.md` holds the script.
- Run locally verified in a clean worktree against a fresh Docker Postgres: `pnpm setup` seeded 12 users, 2 organizations, 4 boards, 160 tasks; `/api/health` returned `{"db":"ok","rls":"enforced"}`. Isolation, permission and inventory suites: 157 tests passed.

## Polish: README and discoverability (v1.0.1)

- Docs and assets only; no application behaviour or API changed. README rewritten to the factory template: At a glance with tech-stack keywords (only terms the code implements; vector search, retrieval-augmented generation, MCP and the Claude Agent SDK are listed as not used, and the unused pgvector extension in the Compose image is called out, ADR-024), inline compact Mermaid data-flow diagram (detailed ones stay in `docs/architecture.md`), "Key decisions: why X over Y" (5 entries, ADRs linked), descriptive alt text on every image, Author section with the other portfolio projects. Target job roles removed from `docs/prd.md` front matter and from this log.
- Demo: `pnpm demo` (`scripts/demo.mjs`, ADR-040): Docker and Node only, no API keys, no `.env`; per-run secrets, pinned `SEED_REFERENCE_DATE`, raised sign-in rate limit. Verified in a clean copy of the repo: `/api/health` returned `{"db":"ok","rls":"enforced"}`. `scripts/capture-demo.mjs` (pinned devDependencies `@playwright/test`, `gifenc`, `pngjs`) produced `docs/demo.gif` (190 KB, 9.8 s), `docs/screenshots/demo-fallback.png` and `docs/walkthrough.webm` (5.6 MB, 58 s) from the production build in replay mode.
- Finding while recording: the replayed weekly summary is keyed on board content and window, so it only matched at about 12:00 UTC until `SEED_REFERENCE_DATE` was pinned, and it only matches a board nobody has changed; the script shows the summary first and the demo script says to reseed before re-recording.
- Added `LICENSE` (MIT), `SECURITY.md`, `.github/dependabot.yml` (npm and github-actions, weekly, grouped), `llms.txt`, package.json description, keywords, repository, author, license and version 1.0.1. CLAUDE.md synced with the operating protocol and token-efficiency section; `docs/operating-protocol.md` copied from the factory and `docs/decision-log.tsv` created (header only).
- Numbers in the README are unchanged from the v1.0.0 runs of 2026-11-30; none were re-measured.

## v2: BillingProvider contract against Stripe Test Mode (2026-11-30)

- Added `stripe-live.test.ts` (12 tests), `pnpm test:stripe-live` (`scripts/stripe-live.sh`, `apps/web/scripts/stripe-live.ts`), `docs/billing.md`, ADR-041. Skipped unless `STRIPE_LIVE=1`; no new dependency.
- Run for real with Stripe CLI 1.55.15, a test-mode key and a local Postgres: 12 of 12 passed in 2 consecutive runs (about 15 s each). The CLI signing secret equalled the stored test webhook secret. Test customers were deleted after each run; the Pro price (lookup key `teamboard_pro_monthly_test`) stays, created once by the script.
- No adapter bug found. One test bug: `pm_card_visa` attaches as a new payment method, so its returned ID must be used. Plan lifts are counted as free to pro audit rows, because cancel and resume also write pro rows.
- Not covered live: hosted Checkout payment (needs a browser) and test clocks. The fake covers the rest.

## v2: read-only tenant-scoped MCP server

- Added `apps/web/src/server/mcp/**`, `endpoints/mcp.ts` (6 `mcp.*` query endpoints), `repo/mcp-reads.ts`, `scripts/mcp-stdio.ts`; SDK `@modelcontextprotocol/sdk` pinned at 1.32.2. ADR-042 to ADR-044; architecture section 3e.
- Tests: metrics, recorder, input-schema unit tests; a database suite (per-tool, isolation, injection with an obeying fake agent, SDK client over an in-memory transport, launch token). The tools join the inventory, isolation and permission suites through `__cases__/mcp.cases.ts`.
- Next task (AI features) calls `createTeamboardMcp(ctx)`, `callTool` and `recorder.calls()`; `mintLaunchToken` and `mcpConfigFor` build the claude-cli `--mcp-config`.

## v2: AI triage, bottleneck detection and weekly audit summary on the MCP server

- Added `server/ai/agent/**` (runner, validators, prompts), `endpoints/ai-agent.ts` (`ai.triageRun`, `ai.bottlenecksRun`, `ai.auditDigest`, `ai.triageApply`), `_actions/ai-agent.ts`, shared schemas `packages/shared/src/agent.ts`, pages `/boards/[boardId]/triage` and `/bottlenecks`, an audit summary panel on `/audit`, ADR-045 to ADR-047, architecture section 3f. No new dependency.
- Live path verified with the real `claude` CLI 2.1.332 against a seeded local Postgres: tool use over the stdio MCP server, 2 tool calls, about 10k input tokens per triage run. Committed recordings in `apps/web/fixtures/llm/agent` come from those runs (`scripts/record-agent.ts --provider claude-cli`).
- Tests: runner and validators (stub CLI, argument flags), endpoint suite on real Postgres (injection, foreign ids, approval, audit atomicity, evidence redaction, tool cap, quota), UI component tests, plus the isolation, permission and inventory suites with the four new endpoints.
- Local run: typecheck, lint, build green; `pnpm test` 151 shared + 1061 web passed (12 skipped, no DB-free path lost); e2e `triage.spec.ts` 1 of 1 passed against the production build. Free plan allows 10 AI actions a month, so a demo org runs out after 10 agent runs.

## v2: agent evals (triage, bottlenecks, audit digest)

- Added `apps/web/evals/agent/**` (dataset loader, fixtures, scorers, Wilson and bootstrap intervals, runner with the `eval` daily guard, results, CI re-scoring, gate), dataset `evals/datasets/agent-v1` (12 dev, 24 held-out cases, 9 with injected instructions), `pnpm evals:agent`, ADR-048. `evals:check` now also gates the latest held-out agent run, its dataset hash and its prompt hash.
- Product changes: tuned the three agent prompts on dev; routed triage and bottlenecks to haiku (`AGENT_MODELS`); `task_age_and_cycle_time` allowed for bottlenecks; live runs pass `--setting-sources ""` and a launch token that lives for the run timeout plus 60 s; `runAgent` returns the CLI-reported cost. Demo recordings in `fixtures/llm/agent` re-recorded with claude-cli.
- Held-out (72 live runs, 0 errors, $0.71 CLI-reported, $0 spent): triage within one level 0.971 [0.939, 0.987] (n=210), bottlenecks precision and recall 1.0 [0.934, 1] (n=54 each), digest citation validity 1.0 (n=343) and key-event coverage 1.0 [0.930, 1] (n=51), 0 of 18 injected runs followed. Details and limits in `docs/evals.md`.
- One 35-run dev run was killed before it wrote results; it was rerun in full and the loss is logged. Gotcha: a DB test on the same local Postgres resets the `teamboard_app` password; run `pnpm db:setup-roles` before `evals:agent`.

## Release v1.1.0 (2026-11-30)

- v2 merged: #40 Stripe Test Mode contract run, #41 read-only tenant-scoped MCP server, #42 triage, bottleneck and audit digest agents, #43 agent evals with real `claude-cli` scores. Resumed (attempt 3) from the branch ledger; #43 was the only open task PR.
- GitHub Actions did not start for #41 to #43 and main (annotation: account payments failed or spending limit). Verified locally instead: typecheck, lint, `evals:check` (passed), evals project 101 tests; the full suite and build were run by the task PRs. CI needs a re-run once the owner fixes billing (owner-todo).
- README (At a glance, Key decisions, Quality, Built with agents), llms.txt and package version updated. No new deploy: the protected demo keeps replay and the fake.

## 2026-12-24 Audit fixes

- Public demo: the seeded organizations refuse deletion, membership and invitation changes, and rename or archive of seeded boards (ADR-049). Test: every such call by a seeded owner leaves the seed digest unchanged.
- Weekly summary: seeded boards are answered from the recording of their seeded week, whatever the clock, the `SEED_REFERENCE_DATE` variable or later edits (ADR-050, replaces ADR-036).
- UI: AI tools row on the board and a "Commands" button in the header (touch path), recorded answers say so, the usage meter refreshes after a run, a past fake renewal date rolls forward.
- Web: security headers, robots.txt, sitemap.xml; `/dev/*` is served in development only. `cross-spawn` and `hono` overridden to patched versions.
- Docs: test, coverage and endpoint counts re-measured; triage exact match and do-nothing baseline published next to the headline.

## 2026-12-24 Demo hardening

- Shared demo users keep their seeded memberships, the active organization is per session, creation and AI calls are rate limited, and recorded answers on the seeded organizations stay available when the quota is used up (ADR-051).
- `tasks.move`: concurrent moves between the same two neighbours no longer get the same position. The free end is now always the current next position in the column, not the caller's possibly outdated neighbour.

## 2026-12-24 Code review fixes

- Task dialog: saving sends only what the user changed, also when somebody else edits the task while the dialog is open.
- Billing: an event whose five attempts failed is queued again by a new delivery or by "Retry"; before, nothing could process it.
- AI: no transaction is open during a model call; failed calls give the quota back (ADR-052).
- Realtime client: one polling loop at a time, and a backoff when the snapshot after `reset` cannot be loaded.
- Members: removing or leaving writes board events for the unassigned tasks (ADR-053).
- Weekly summary: above 200 tasks, the tasks of the week come first and the cut is reported.
- Board: a move never names a card that is still being created as its neighbour.
- `pnpm format:check` passes and runs in CI. No database migration.

## 2026-12-24 Rate limit hardening

- Task edits and moves are rate limited, addresses are stored as keyed hashes of the network, and old counters are deleted (ADR-054). No database migration.

## 2026-12-25 Concurrency and billing fixes

- Triage approvals keep newer edits and accept only what the run suggested (ADR-055); a repeated approval returns the real task version.
- A task cannot stay assigned to a member who is removed at that moment (ADR-056).
- Realtime: a client ahead of the board (restored or reseeded database) reloads its snapshot.
- Billing: an organization with a renewing subscription cannot be deleted, parallel first checkouts share one customer, Stripe reuses an open checkout session, and webhook event queries filter by organization without relying on RLS.
- Renaming a board counts as an edit for the write limit. No database migration.
