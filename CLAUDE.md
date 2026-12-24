# Project rules (copied from the portfolio factory)

Follow the factory rules: TypeScript strict, pnpm, Zod at boundaries, tests with every change, conventional commits, one PR per task (squash).
Public repository and public demo. Never commit secrets, personal e-mail addresses or private data; on the public demo the seeded organizations are locked against deletion and membership changes (`server/kit/demo-guard.ts`, ADR-049). Use `.env` (gitignored) and `.env.example`. Build secret-shaped test strings at runtime; a committed literal makes GitGuardian flag the PR.
Definition of done: typecheck, lint, tests, build, e2e on touched flows, evals not regressed, reviewers approved, docs updated, build-log entry.
Log every phase to docs/build-log.md; record decisions in docs/decisions.md (ADR, 3-6 lines).

## TeamBoard specifics

- Tenant isolation is the top invariant. Every query goes through the tenant-scoped repository with an `OrgContext` derived from the session on the server, never from client input. Foreign IDs return 404. Postgres RLS is the second layer (app connects as `DATABASE_URL_APP`, a non-owner role). Every new server action or route handler must be added to the isolation and permission suites (an inventory test enforces it).
- Roles: owner / admin / member / viewer. Permission checks live in `packages/shared` (one matrix, tested exhaustively), never ad hoc in components.
- Audit events are written in the same transaction as the change; the table is append-only for the app role.
- Billing goes through `BillingProvider` (`fake` default, `stripe` test mode locally). Webhooks: verify the signature on the raw body, dedupe by event ID, never trust event order (re-fetch state). Contract tests pin Stripe's payload shape.
- Realtime goes through `RealtimeTransport`; the transport choice is an ADR. Clients catch up from persisted `board_events` after reconnect.
- AI goes through `LlmProvider` (`replay` deployed, `claude-cli` local/evals, `api`, `fake` tests). Task text is untrusted input; structured outputs are validated with Zod.
- `DEMO_MODE` enables one-click seeded sign-in. It is on for the public demo, which holds synthetic data only; every new endpoint that deletes or takes over a seeded organization must call the demo guard. All data is synthetic; say so in the UI and README.
- Monorepo: one `.env` at the repo root (loaded by `src/lib/root-env.ts`).

## Operating protocol (always on)

@docs/operating-protocol.md
Token efficiency: keep reports short (at most 15 lines), delegate heavy reading to subagents, test the affected scope per task and the full suite once per wave, do not re-plan on resume (rebuild state from the branch ledger and docs/decision-log.tsv).
