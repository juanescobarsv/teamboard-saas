# TeamBoard case study

TeamBoard is a public portfolio project (live demo: https://teamboard-saas-psi.vercel.app): a multi-tenant team board built to make multi-tenancy, permissions, realtime sync, billing webhooks and AI features testable. All data is synthetic, billing is a local fake, and the deployed AI replays recordings. Numbers below come from `docs/build-log.md` and `docs/evals.md`; nothing here is a production or customer figure.

## Problem

A small product team shares one SaaS with other companies. Four things must hold: nobody outside the organization reads a board, a viewer cannot edit, two people moving cards at once do not lose work, and paying for a plan lifts a limit exactly once. Each is a classic way for a multi-tenant app to fail, so each got a test that can fail.

## Approach

- **Isolation in two layers.** Every query on tenant data filters by an `OrgContext` minted on the server from the session; Postgres RLS (app connects as a non-owner role) is the second layer, except on the auth tables (organizations, members, invitations), which have only the filter. The isolation suite runs every endpoint as organization B's owner with organization A's IDs, once with RLS and once as the owner role without it. Result on 2026-12-24: 46 endpoints, every case `not_found` or own-organization-only, 197 tests across the isolation, permission and inventory suites.
- **One permission matrix.** `packages/shared` holds it; Better Auth roles and UI gating derive from it. The permission suite runs 4 roles plus anonymous over every endpoint. An inventory test fails if an action or route is not registered with cases.
- **The log is the truth.** A board mutation, its `board_events` row and its audit row commit in one transaction. Realtime (SSE tail of the log, ADR-012) only says "look again"; clients catch up from the persisted sequence. A convergence suite drops, duplicates and delays hints with random reconnects: 200 mutations x 5 seeds x 2 transport setups, 0 lost, 0 duplicated.
- **Webhooks as untrusted, unordered, at-least-once.** Verify the raw body, dedupe by event ID, acknowledge, process by re-fetching state. Suites cover triple delivery, 10 parallel deliveries, crashes at three points, 24 shuffles of the event order (one subscription row each time) and 31 payload mutations x 6 event types (all rejected).
- **AI behind a provider interface.** Task text is untrusted. Output is Zod-validated; a confirmed draft uses the same write path as manual creation. The deploy replays committed recordings, so it costs $0 and is deterministic.

## Results

| Area                                                       | Result                                                                                  | Source         |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------- |
| NL task creation (82 held-out sentences)                   | field match 0.997, schema-valid 100%, 0 invented assignees, unresolved flagged 18 of 19 | docs/evals.md  |
| Weekly summary (20 weeks, 164 items)                       | faithfulness 0.988 (162 of 164), citation validity 100%                                 | docs/evals.md  |
| Prompt injection (11 hostile sentences, 10 poisoned weeks) | 0 followed, 0 leaks, 0 foreign IDs                                                      | docs/evals.md  |
| Realtime, cross-instance path, 200 frames                  | p50 319 ms, p95 478 ms (target 1 s)                                                     | build log H7   |
| Realtime, deployed, 15 moves, by hand                      | p50 107 ms, p95 402 ms                                                                  | build log Ship |
| Webhook acknowledge, 100 deliveries x 3 runs               | p95 4.6, 4.3, 3.4 ms                                                                    | build log H7   |
| Coverage                                                   | web 94.8% statements, 86.1% branches; shared 91.8% / 92.0% (2026-12-25)                 | `pnpm test`    |
| Lighthouse (local build)                                   | perf 100 and a11y 100 on sign-in and board                                              | build log H1   |
| e2e soak                                                   | 120 of 120 passed locally, no retries                                                   | build log H5   |
| API spend                                                  | $0 (subscription CLI for evals, replay on the deploy)                                   | docs/evals.md  |

## What the tests found

Real defects caught by the suites and reviews, all fixed:

- A webhook signature dated in the future was accepted, and overlapping drains could exhaust the connection pool and hang the processor (ADR-034).
- `ai.summary` loaded input before checking `ai:use`, so viewers could reach it (security review of M13).
- Lint-boundary and inventory-scan bypasses, including a relative import that slipped past a lint pattern.
- A real contrast failure: danger buttons at about 4.2:1 in both themes, found by the axe spec.
- The replayed weekly summary missed because its window ended at the real clock; fixed in ADR-036, then for good in ADR-050 after the public demo missed again.
- Test-side findings: the soak showed one e2e flow was not repeatable and another failed from repeat 11 because earlier runs left cards on the seeded board.

## How it was built

An orchestrator (Opus) delegated to role subagents from the portfolio factory; 40 planned tasks became a 20-PR merge map and 32 pull requests were merged by the hardening phase. Planning hit the 5-hour usage limit six times before the plan was committed. The human fixed the constraints (at the time a private repo behind Deployment Protection, synthetic data, no external publishing) and approved decisions. See `docs/build-log.md`.

## Limits and honest caveats

- Evals are one held-out run per suite, one labeller, and the judge is the same model family as the generator. They show the features work on this dataset, not on real user phrasing.
- The deployed demo cannot show live model quality (replay), and billing never touched real Stripe on the deploy.
- Latency numbers are laptop numbers except the 15-move deployed measurement, which was taken from outside the browser through the Vercel CLI.
- Not done: rate limits on billing endpoints, an organization-scoped queue for `retryJobs`; the soak workflow has not yet run in GitHub Actions.
- The repository and the live demo are public; the demo holds synthetic data only and the deployed AI replays recordings.
