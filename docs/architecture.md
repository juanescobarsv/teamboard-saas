# TeamBoard architecture

Stage B plan output, 2026-11-29. Source of truth for scope is `docs/prd.md`; decisions are in `docs/decisions.md` (ADR-012 to ADR-056); tasks are in `docs/plan.md`. The design shipped as v1.0.0; measured results are in `docs/build-log.md` and `docs/evals.md`, not in this file.

## 1. Invariants

1. **Tenant isolation, two layers.** Every query on a tenant table runs with an `OrgContext` derived from the session on the server (layer 1, an explicit `organization_id` filter, in `server/repo` or in the endpoint itself) inside a transaction whose `app.org_id` setting drives Postgres RLS (layer 2). A foreign ID is a 404. Each layer is tested with the other one disabled. The auth tables (organizations, members, invitations, sessions) have no RLS: for them the filter in `server/auth` is the only layer.
2. **One permission matrix.** `packages/shared/permissions` is the only place that says which role may do what. The server pipeline checks it; the UI and Better Auth's role definitions are generated from it.
3. **The log is the truth.** A board mutation, its `board_events` row and its `audit_events` row commit in one transaction (creating or archiving a board writes only the audit row). The realtime transport only says "look again".
4. **Webhooks are at-least-once, unordered and untrusted until verified.** Verify the raw body, dedupe by event ID, acknowledge, then process by re-fetching provider state.
5. **No AI-only write path.** The model returns a draft or a summary; validated output is shown, and a confirmed draft goes through the same action as manual creation.
6. **Synthetic and public.** The repository and the demo are public; the demo holds synthetic data only, labelled as such, with no external posting.

## 2. Components

```mermaid
flowchart TB
  subgraph browser["Browser (two sessions in e2e)"]
    ui["Server-rendered pages + client islands"]
    engine["SyncEngine: confirmed state + pending mutations"]
    stream["EventSource, JSON polling fallback"]
  end

  subgraph web["apps/web: Next.js 16 on Vercel, Node runtime, public demo"]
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

## 3. Data flows

### 3a. Tenant-scoped request path

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as app (_actions or route.ts)
  participant K as kit pipeline
  participant BA as Better Auth
  participant R as repository
  participant P as Postgres (teamboard_app)
  B->>A: call with session cookie and raw input
  A->>K: endpoint.action(raw)
  K->>BA: getSession(headers)
  BA-->>K: user and activeOrganizationId
  K->>P: read member row (user, organization)
  Note over K: no session = unauthenticated, no membership = not_found
  K->>K: Zod parse, then can(role, resource, action)
  K->>P: BEGIN and set_config app.org_id, app.user_id (transaction-local)
  K->>R: handler(ctx, tx, input)
  R->>P: SQL filtered by organization_id (layer 1), RLS policy organization_id = app_org() (layer 2)
  P-->>R: rows of this organization only, a foreign id yields none
  R->>P: INSERT audit_events in the same transaction
  K->>P: COMMIT
  K-->>B: ok with data, or typed error (not_found for foreign ids)
```

Details that implementers must keep:

- `OrgContext` is a branded type with two constructors only: `resolveOrgContext` (session plus a fresh `member` row; role is never cached across requests) and `systemOrgContext` (import-restricted; used by the webhook job, invitation acceptance, organization creation and the seed).
- The first statement of every org transaction is `select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)`. The third argument makes it transaction-local, which is the only form that is safe behind PgBouncer transaction pooling.
- `app_org()` is `nullif(current_setting('app.org_id', true), '')`. A custom setting that was set once reads as an empty string in later transactions on the same connection, so the `nullif` is required.
- The permission check runs on the caller's role in the caller's own organization before any ID is looked up, so a 403 never depends on whether a foreign ID exists.
- Non-GET route handlers reject a present cross-origin `Origin` header (ADR-031: judged only when the header is present; browsers always send it on cross-site writes), except the webhook, which is authenticated by signature.
- The transaction is also bound to AsyncLocalStorage. Better Auth's Drizzle adapter receives a proxy that resolves to the bound transaction, so `auth.api.createInvitation` and similar calls commit or roll back with our audit row (ADR-014).

### 3b. Board mutation to other sessions

```mermaid
sequenceDiagram
  autonumber
  participant A as Session A (SyncEngine)
  participant S as tasks.move endpoint
  participant P as Postgres
  participant T as RealtimeTransport
  participant E as events route (one per stream)
  participant C as Session B (SyncEngine)
  C->>E: GET events after=41 (authorized per organization and board)
  A->>A: apply optimistic move, queue mutation m1
  A->>S: move(taskId, target, expectedVersion, mutationId m1)
  S->>P: BEGIN, set org context
  S->>P: UPDATE boards SET last_seq = last_seq + 1 RETURNING 42 (row lock)
  S->>P: check task version, UPDATE task, INSERT board_events seq 42, INSERT audit_events
  S->>P: COMMIT
  S->>T: publish(boardId, 42) as a hint only
  S-->>A: ok with event 42
  A->>A: apply 42, drop pending m1
  T-->>E: hint on the same instance, otherwise the poll timer fires
  E->>P: read board_events after 41 in an org-scoped transaction
  E-->>C: SSE frame with id 42
  C->>C: apply 42 (idempotent by seq)
  Note over E,C: the stream closes after 25 s, the client reconnects with after=42 and is authorized again
  Note over A,S: a stale expectedVersion rolls m1 back with a message, nothing is written
```

Protocol:

- `GET /api/boards/:boardId/events?after=<seq>`. With `Accept: text/event-stream` it streams; otherwise it returns `{ events, lastSeq }` once. Catch-up, polling fallback and the live stream are the same read.
- Frames: `id: <seq>` + `data: <BoardEvent JSON>`; `retry: 300`; `event: bye` before a planned close; `event: reset` when the client is more than 500 events behind, or ahead of the board after a restore or a new seed (the client then reloads a snapshot).
- Server loop per stream: read after cursor, write frames, then `await race(hint(boardId), sleep(REALTIME_POLL_MS))`; stop at `REALTIME_STREAM_MAX_MS` or on client abort. Each read is its own `withOrgTx`, so RLS guards every poll and no connection is held between polls.
- Client (`lib/realtime-client.ts`): reconnect immediately after `bye`; backoff 250 ms to 5 s with jitter on error; after three failures switch to one JSON polling loop every 2 s and retry SSE every 30 s; the same backoff when a snapshot asked for by `reset` cannot be loaded; close while `document.hidden` and catch up on return; stop on 401 or 404 and report `access_lost`.
- `SyncEngine` (shared, pure): `confirmed` state at `seq`, a queue of pending mutations, `view = pending rebased over confirmed`. A server event whose `mutationId` matches a pending entry removes it. A gap (`seq` not equal to last + 1) sets `needsCatchUp`. Applying a `seq` at or below the current one is a no-op.
- Conflict policy: per-task `version`; a write with a stale `expectedVersion` is rejected with `stale`, rolled back locally and followed by a catch-up. Ordering is last-writer-wins by `seq`.
- Positions are fractional index strings computed on the server under the board lock, stored with `COLLATE "C"`, sorted by `(position, id)`.

### 3c. Billing webhook

```mermaid
sequenceDiagram
  autonumber
  participant F as Fake provider (in process) or Stripe (local HTTP)
  participant H as handleWebhookRequest
  participant P as Postgres
  participant J as job runner (after the response, and sweeps)
  participant V as BillingProvider
  F->>H: raw body and Stripe-Signature header
  H->>H: verify signature on the raw body, 5 minute tolerance
  Note over H: invalid = 400, nothing persisted
  H->>P: resolve organization from the customer id (SECURITY DEFINER lookup)
  H->>P: one transaction, upsert webhook_events by event id and insert a job if new (requeue it if every attempt had failed)
  H-->>F: 2xx (a duplicate of a processed event only bumps delivery_count)
  J->>P: claim due jobs FOR UPDATE SKIP LOCKED
  J->>P: BEGIN org-scoped, advisory lock per organization, lock the event row
  J->>V: re-fetch the current subscription
  V-->>J: current status
  J->>P: write subscriptions and audit only if the state changed, mark event processed, job done
  J->>P: COMMIT
  Note over J,P: failure = rollback, attempts plus one, retry with backoff, visible on the billing page
```

- `handleWebhookRequest(rawBody: string, signature: string | null)` is the entire body of `POST /api/webhooks/billing`; the route only reads `await request.text()` and the header. The fake provider calls the same function directly (ADR-018), so the deploy needs no HTTP hop through Deployment Protection.
- Verification uses the static `Stripe.webhooks.constructEvent(rawBody, signature, secret, 300)` for both providers. The secret is `STRIPE_WEBHOOK_SECRET` or `BILLING_FAKE_WEBHOOK_SECRET`.
- Unhandled event types and events for an unknown customer are acknowledged with 200 and not persisted (logged as `ignored` or `unroutable`).
- Job triggers: Next `after()` in the request that persisted the event; the next webhook; billing page load; the owner's "Retry" button, which also requeues the organization's failed events. Backoff 5 s, 30 s, 2 min, 10 min, 1 h; 5 attempts; locks older than 2 minutes are reclaimed.
- "Exactly one transition per event ID": the processor locks the `webhook_events` row and exits if it is already `processed`. "Same final state for every order": state comes from the re-fetch, never from the payload or arrival order.
- Handled types: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
- Checkout always writes the `billing_customers` mapping before the checkout session is created, so an event can always be routed. Checkouts of one organization run one at a time (subscription row lock), and with Stripe an open session is returned again instead of creating a second one.
- `org.delete` answers `conflict` while a paid subscription renews: the mapping would go with the organization, and nothing here could cancel it afterwards.

### 3d. AI provider path

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant E as ai.draftTask or summary route
  participant G as budget (quota, daily guard)
  participant L as LlmProvider
  participant V as validators
  participant P as Postgres
  B->>E: sentence or boardId
  E->>P: load board context through the repository (caller's organization)
  E->>G: consume a monthly AI action, daily guard for live providers
  Note over G: refused = typed error, manual creation and replay keep working
  E->>L: prompt with aliases and delimited data blocks
  L-->>E: text or stream (replay, claude-cli, fake)
  E->>V: Zod parse, alias allowlist, citation check, one repair retry
  V-->>E: validated draft or items, flags for dropped references
  E->>P: INSERT ai_calls and audit_events
  E-->>B: draft preview (no task written) or validated summary stream
  B->>E: confirm = tasks.create, the same action as manual creation
```

- `LlmProvider { id; generate(req): Promise<LlmResult>; stream(req): AsyncIterable<LlmChunk> }`, where `req = { feature, model: "haiku" | "sonnet", system, user, maxOutputTokens, signal }`. Structured output is parsed and validated by our code, not by the provider.
- Providers: `replay` (default when deployed; recordings imported statically, keyed by `sha256(feature + normalized input)`; a miss is a typed `replay_miss`), `claude-cli` (spawns `claude -p --model ...` with tools disabled, prompt on stdin, 60 s timeout), `fake` (tests). The `api` provider is cut (ADR-026).
- The model never sees database IDs: members `m1..`, columns `c1..`, tasks by per-board number `T17`. Aliases outside the request's allowlist are dropped and flagged.
- NL creation: sentence up to 500 characters; result is a `TaskDraft` with `unresolved` fields; invalid output gets one repair retry, then a plain draft with the sentence as title.
- Weekly summary: last 7 days, at most 300 events and 200 tasks (tasks touched in the window first, then open ones; either cut is flagged); counts (created, completed, overdue) come from SQL and are rendered by the app; the model emits JSON Lines and every line is validated and citation-checked before it is streamed as an NDJSON frame (`item`, `flag`, `counts`, `done`). No activity returns a fixed summary without a model call.
- Quota: every call (replay included) consumes one monthly AI action; a used-up quota still allows replay on the shared demo organizations (ADR-051); only live providers consume the daily guard (`llm_daily_usage`, bucket `app` or `eval`). A guard refusal consumes no quota. The charge commits before the model is called and is given back when the call fails, so a slow model holds no lock and no connection (ADR-052).
- One `ai_calls` row per draft request and per answered agent run or summary; one that fails before it answers writes none. The row holds tokens, latency and an API-equivalent cost estimate from a dated price table constant. Draft and summary calls also have one `@opentelemetry/api` span each (no-op without an SDK).

### 3e. MCP server (read-only, ADR-042 to ADR-044)

```mermaid
flowchart LR
  sess["Session / launch token"] -->|"OrgContext (server-side)"| mk["createTeamboardMcp(ctx)"]
  mk --> srv["McpServer: 6 read tools"]
  agent["Agent (claude-cli, replay, fake)"] -->|"tool name + args only"| srv
  srv --> ep["mcp.* query endpoints (kit)"]
  ep -->|"permission matrix, withOrgTx"| repo["repo/mcp-reads.ts, audit.ts"]
  repo --> pg[("Postgres RLS, app role")]
  srv --> rec["ToolCallRecorder: name, args, result digest"]
```

- Tools: `list_backlog_items`, `board_stats`, `column_stats`, `task_age_and_cycle_time`, `assignee_load`, `recent_audit_events`. Each is a query endpoint `mcp.<tool>`, so the isolation, permission and inventory suites cover it with a case in `__cases__/mcp.cases.ts`.
- The `OrgContext` is captured by closure when the run starts. No input schema has an organization or user field, input objects are strict (extra keys are rejected), and every output is Zod-validated. A foreign board, column or task is `not_found`.
- Free text (task titles, column and member names, audit summaries) is returned as `{untrusted: true, text}`, cut to 120 characters (300 for audit summaries), with a notice that it is data. Result sizes are bounded by a `limit` (at most 50) and a scan cap of 1000 tasks (`truncated` flags it).
- stdio (`scripts/mcp-stdio.ts`): the org comes from a signed, expiring launch token minted from a session context; the process re-reads the membership (fresh role) before binding.

### 3f. AI agent features (ADR-045 to ADR-047)

```mermaid
flowchart LR
  ui["Triage / Bottlenecks / Audit summary pages"] -->|"server action, session ctx"| act["ai.triageRun, ai.bottlenecksRun, ai.auditDigest"]
  act --> gate["ai:use, authorizeAiCall: monthly quota, daily guard"]
  gate --> run["runAgent, cap 8 tool calls, per-feature tool allowlist"]
  run -->|"claude-cli: stdio MCP, --tools '' + allowedTools"| mcp["MCP read tools (3e)"]
  run -->|"replay / fake: recorded trace, in-process"| mcp
  mcp --> rec["ToolCallRecorder"]
  run --> val["Zod + allowlist validation: task numbers, members, evidence seqs, audit ids"]
  val --> out["suggestions / findings / digest + evidence"]
  out -->|"human approves one suggestion"| apply["ai.triageApply (task:update)"]
  apply -->|"same transaction"| w["task update + board event + audit task.triage_applied"]
```

- Features: `backlog_triage` (suggest priority and assignee), `sprint_bottlenecks` (growing queues, stale or overdue tasks, overloaded assignees), `audit_digest` (weekly summary of `audit_events`). Each run gates on `ai:use` (digest: `audit:read` and `ai:use`), consumes one monthly action, consumes the daily guard when live, and writes one `ai_calls` row (tokens, cost estimate) and one `ai.*_generated` audit event.
- The model has no organization argument. In-process runs close over the session `OrgContext`; the live path launches `claude -p` with `--tools ""`, `--strict-mcp-config`, `--allowedTools` limited to the feature's read tools and a signed launch token. More than 8 tool calls stops the run; a tool outside the feature's allowlist is refused and recorded.
- Nothing is applied by a run. A suggestion names a task by its board number; the server resolves it against the open tasks of that board, drops unknown or duplicate ones, and drops any assignee that is not a member. `ai.triageApply` (`task:update`) applies one approved suggestion through the locked board path, only with the values the run returned (signed, ADR-055) and only if the task has not changed since the run, and writes `task.triage_applied`, with the run id and provider as source, in the same transaction. It is idempotent per (run, task).
- Evidence is the recorder's list (name, arguments, result digest). Bottleneck findings cite call numbers and are dropped without a recorded successful call. Roles without `audit:read` receive digests only: arguments and previews are removed on the server. Digest citations are checked against `audit_events` of the organization; foreign or unknown ids are stripped and an item left without one is dropped.
- Replay: `fixtures/llm/agent/*.json` hold the trace of a real `claude-cli` run per seeded board and organization (tool calls plus answer, keyed by `sha256(feature + prompt)`; prompts carry the board or organization name, no IDs). Replay re-runs the calls against the live database, so the evidence is real.

## 4. Data model (Drizzle, `apps/web/src/db/schema`)

IDs are `text` (Better Auth IDs are text; ours are server-generated UUIDs). Every table is in exactly one class; a catalog test fails on an unclassified table.

### Auth tables (`schema/auth.ts`, generated for Better Auth; no RLS; read and written only through `server/auth`)

| Table          | Key columns and constraints                                                                 |
| -------------- | ------------------------------------------------------------------------------------------- |
| `user`         | `id` pk, `email` unique, `name`, `email_verified`, timestamps                               |
| `session`      | `id` pk, `user_id` fk, `token` unique, `expires_at`, `active_organization_id`               |
| `account`      | `id` pk, `user_id` fk, `provider_id`, `password` (hash; absent for seeded users)            |
| `verification` | Better Auth internal                                                                        |
| `organization` | `id` pk, `name`, `slug` unique, `created_at`                                                |
| `member`       | `id` pk, `organization_id` fk, `user_id` fk, `role`, unique (`organization_id`, `user_id`)  |
| `invitation`   | `id` pk, `organization_id` fk, `email`, `role`, `status`, `expires_at` (48 h), `inviter_id` |
| `rate_limit`   | Better Auth limiter storage (`key`, `count`, `last_request`)                                |

### Tenant tables (`schema/tenant.ts`; listed in `TENANT_TABLES`)

All have `organization_id text not null references organization(id) on delete cascade`, RLS enabled, and one policy `tenant_isolation for all using (organization_id = app_org()) with check (organization_id = app_org())`. Parent references are composite `(organization_id, <parent>_id)` so a cross-tenant reference cannot be stored.

| Table               | Key columns and constraints                                                                                                                                                                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boards`            | `id` pk, `name`, `last_seq bigint default 0`, `task_counter int default 0`, `archived_at`, `created_by`; unique (`organization_id`, `id`)                                                                                                                                                                                          |
| `board_columns`     | `id` pk, `board_id`, `name`, `position text collate "C"`, `is_done boolean`; fk (`organization_id`, `board_id`)                                                                                                                                                                                                                    |
| `tasks`             | `id` pk, `board_id`, `column_id`, `number int`, `title`, `description`, `assignee_id`, `priority` (`low`, `medium`, `high`, `urgent`), `due_date date`, `position text collate "C"`, `version int default 1`, `completed_at`, `created_by`, timestamps; unique (`board_id`, `number`); index (`board_id`, `column_id`, `position`) |
| `board_events`      | `id` pk, `board_id`, `seq bigint`, `type`, `payload jsonb`, `task_id`, `actor_id`, `mutation_id`, `created_at`; unique (`board_id`, `seq`); unique (`board_id`, `mutation_id`); app role: INSERT and SELECT only                                                                                                                   |
| `audit_events`      | `id` pk, `actor_type` (`user`, `system`), `actor_id`, `action`, `target_type`, `target_id`, `board_id` nullable, `summary jsonb`, `request_id`, `created_at`; index (`organization_id`, `created_at desc`, `id`); app role: INSERT and SELECT only                                                                                 |
| `email_outbox`      | `id` pk, `kind`, `to_email`, `payload jsonb`, `invitation_id`, `created_at`, `sent_at` (always null)                                                                                                                                                                                                                               |
| `billing_customers` | `organization_id` pk, `provider`, `customer_id`; unique (`provider`, `customer_id`)                                                                                                                                                                                                                                                |
| `subscriptions`     | `organization_id` pk, `provider`, `subscription_id`, `status`, `plan` (`free`, `pro`), `cancel_at_period_end`, `current_period_end`, `last_event_id`, `updated_at`; also the lock row for count limits                                                                                                                             |
| `usage_counters`    | pk (`organization_id`, `metric`, `period_start`), `count int`; metric `ai_actions`, period = UTC month                                                                                                                                                                                                                             |
| `webhook_events`    | `id` pk (provider event ID, global), `provider`, `type`, `payload jsonb`, `status` (`received`, `processed`, `failed`), `attempts`, `delivery_count`, `last_error`, `received_at`, `processed_at`, `last_delivery_at`                                                                                                              |
| `ai_calls`          | `id` pk, `user_id`, `feature`, `provider`, `model`, `input_tokens`, `output_tokens`, `latency_ms`, `cost_estimate_usd numeric(10,6)`, `status`, `request_id`, `created_at`                                                                                                                                                         |

### System tables (`schema/system.ts`; no organization policy; importable only from `server/billing`, `server/ai/budget.ts`, `server/kit/rate-limit.ts`)

| Table                  | Key columns and constraints                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jobs`                 | `id` pk, `kind`, `organization_id`, `ref_id`, `status` (`queued`, `running`, `done`, `failed`), `attempts`, `max_attempts default 5`, `run_after`, `locked_at`, `last_error`; unique (`kind`, `ref_id`); index (`status`, `run_after`). Holds IDs only, no tenant content |
| `llm_daily_usage`      | pk (`day`, `bucket`), `count int` (replaces the scaffold's `daily_budget`)                                                                                                                                                                                                |
| `rate_limits`          | `key` pk, `window_start`, `count`                                                                                                                                                                                                                                         |
| `fake_billing_objects` | `id` pk, `kind` (`customer`, `checkout_session`, `subscription`, `invoice`, `event`), `data jsonb`, timestamps. The fake provider's remote state, standing in for Stripe's servers                                                                                        |

### Database objects outside Drizzle tables (custom SQL migrations)

- Role `teamboard_app` (created NOLOGIN by migration; `db:setup-roles` sets LOGIN and the password from `DATABASE_URL_APP`). Never owner, superuser or BYPASSRLS.
- `app_org()` (stable SQL function) and `app_resolve_billing_org(provider, customer_id)` (SECURITY DEFINER, fixed `search_path`, EXECUTE for `teamboard_app` only).
- Grants: explicit per table. `audit_events` and `board_events` get INSERT and SELECT only. No privilege on the migrations table.
- RLS is ENABLE, not FORCE: the owner (migrations, seed) bypasses it; cascades from `organization` run as the owner, so deleting an organization removes its rows including audit.

Schema freeze: all tables above are created in T02. Fan-out tasks do not add migrations (ADR-028).

## 5. Module layout

```
apps/web/
  drizzle/                 generated SQL + meta, and custom SQL migrations
  e2e/                     Playwright: fixtures.ts, global-setup.ts, helpers/<flow>.ts, <flow>.spec.ts
  evals/                   datasets/v1/**, runner/**, results/**, targets.ts, check.ts
  fixtures/                stripe/** (transcribed), billing/sequences/**, llm/replay/** (recorded)
  scripts/                 db-migrate, db-setup-roles, db-seed, setup, record-llm, measure-realtime
  src/
    app/                   routes only
      _actions/<group>.ts  the only "use server" files; each export is endpoint.action
      (auth)/              sign-in, sign-up, accept-invite/[id]
      (app)/               layout (shell), onboarding, boards, boards/[boardId], boards/[boardId]/summary,
                           members, audit, billing, billing/checkout/[sessionId]
      api/                 auth/[...all], webhooks/billing, boards/[boardId]/events, ai/summary, health
    components/            ui/ (primitives), shell/, board/, members/, billing/, audit/, palette/, ai/
    db/                    client.ts, tx.ts, migrate.ts, assert-app-role.ts, schema/**, seed/**
    lib/                   root-env.ts, env.ts, logger.ts, theme.ts, commands.ts, shortcuts.ts,
                           realtime-client.ts, auth-client.ts, seed-manifest.ts
    server/
      auth/                auth.ts, access-control.ts, tx-adapter.ts, org-context.ts, http-allowlist.ts,
                           membership.ts, organizations.ts, demo-plugin.ts
      kit/                 endpoint.ts, errors.ts, registry.ts, request-id.ts, audit.ts, limits.ts,
                           rate-limit.ts, write-limits.ts, client-network.ts, demo-guard.ts,
                           system-context.ts
      endpoints/           <group>.ts, __cases__/<group>.cases.ts, __suites__/{harness,inventory,isolation,permissions}
      repo/                boards.ts, tasks.ts, events.ts, audit.ts, billing.ts, summary.ts, ai-context.ts,
                           mcp-reads.ts
      mcp/                 server.ts (createTeamboardMcp), recorder.ts, launch.ts, metrics.ts, untrusted.ts
      realtime/            transport.ts, memory.ts, pg-tail.ts, stream.ts, index.ts, __suites__/convergence.test.ts
      billing/             provider.ts, index.ts, fake/**, stripe.ts, webhook.ts, jobs.ts, processor.ts, __suites__/**
      ai/                  provider.ts, fake.ts, replay.ts, claude-cli.ts, budget.ts, calls.ts, aliases.ts,
                           active.ts, charged.ts, record.ts, recorded-week.ts, agent/**,
                           nl-create.ts, summary.ts, citations.ts, prompts/**
      email/               provider.ts, outbox.ts
      observability/       otel.ts
    test/                  db-harness.ts, global-setup.ts, race.ts
packages/shared/src/       permissions.ts, roles.ts, errors.ts, plan-limits.ts, billing.ts, ai.ts,
                           board/{events,reducer,ordering,sync}.ts
```

`packages/shared` is consumed through explicit subpath exports (`@teamboard/shared/permissions`, `/board`, `/billing`, `/ai`, `/errors`, `/plan-limits`), declared once in T03 so parallel tasks never edit a barrel file.

Import boundaries (ESLint `no-restricted-imports`, checked again by the inventory test):

| From                                                                                                                           | May not import                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `src/app/**`, `src/components/**`                                                                                              | `@/db/**`, `@/server/repo/**`, `@/server/kit/system-context` (pages call endpoints only) |
| everything except `src/server/auth/**`, `src/db/seed/**`                                                                       | `@/db/schema/auth`                                                                       |
| everything except `server/billing/**`, `server/ai/budget.ts`, `server/kit/rate-limit.ts`, `src/db/**`                          | `@/db/schema/system`                                                                     |
| everything except `server/billing/processor.ts`, `server/endpoints/{org,members}.ts`, `server/mcp/launch.ts`, `src/db/seed/**` | `systemOrgContext`                                                                       |
| runtime code                                                                                                                   | `DATABASE_URL` (owner); only `scripts/**` and `src/db/migrate.ts` read it                |

## 6. Endpoint kit and inventory (ADR-025)

```ts
type Access =
  // session + membership + matrix, runs in withOrgTx; with tx: "own" the handler opens its own
  | { kind: "org"; permission: [Resource, Action]; tx?: "own" }
  | { kind: "user" } // session only: create org, switch org, accept invitation
  | { kind: "public"; auth: "signature" | "none" }; // webhook, health, auth handler

defineAction({ id, access, input, handler }); // mutation; exported from src/app/_actions/<group>.ts
defineQuery({ id, access, input, handler }); // read; awaited from server components
defineRoute({ id, method, access, params, handler }); // route.ts re-exports endpoint.handler

interface Endpoint<I, O> {
  id: string; // "tasks.move"
  access: Access;
  action(raw: unknown): Promise<Result<O>>; // context from the session
  run(ctx: OrgContext | UserContext | null, raw: unknown): Promise<Result<O>>; // same pipeline, context supplied
}

type Result<T> = { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };
type ErrorCode =
  | "unauthenticated"
  | "not_found"
  | "forbidden"
  | "invalid_input"
  | "stale"
  | "conflict"
  | "limit_reached"
  | "rate_limited"
  | "replay_miss"
  | "unavailable";
```

Pipeline order is fixed: session, membership (`OrgContext`), Zod, `can()`, `withOrgTx`, handler. Endpoints that call a model declare `tx: "own"`: the kit opens no transaction and the handler uses short ones before and after the call (ADR-052). HTTP mapping for route handlers: 401, 404, 403, 400, 409, 409, 403, 429, 404, 503. Pages turn `not_found` and `forbidden` into `notFound()`.

Case files, one per endpoint group, so parallel tasks never share a file:

```ts
// src/server/endpoints/__cases__/tasks.cases.ts
export default defineCases("tasks", {
  "tasks.move": {
    input: (w) => ({
      boardId: w.a.board.id,
      taskId: w.a.tasks[0].id,
      toColumnId: w.a.columns[1].id,
      expectedVersion: 1,
      mutationId: w.id(),
    }),
    isolation: "not_found", // "empty" for list queries
    // the permission expectation is derived from can(role, ...access.permission)
  },
});
```

`w` is the harness world: organizations `a` and `b`, each with one user per role, a board with columns, tasks and events, a pending invitation, a billing customer, a subscription, a webhook event and an AI call.

- **Inventory test** fails when: an export of a module under `src/app/_actions` or a `route.ts` is not identity-equal to a registered endpoint's `action` or `handler`; `"use server"` appears outside `src/app/_actions`; a registered endpoint has no case; a matrix cell has no endpoint.
- **Isolation suite**: every case called by the owner of organization `b` with organization `a`'s IDs returns `not_found` or an empty result, and organization `a`'s row counts are unchanged. It runs twice: as `teamboard_app` (both layers) and as the owner role (RLS bypassed, repository filter alone).
- **Permission suite**: 4 roles x every endpoint through `endpoint.run`; expected outcome from `can()`.
- **DB-layer suite** (T02): raw SQL as `teamboard_app` with no context and with the wrong context on every table in `TENANT_TABLES`.

## 7. Dependencies and scripts (declared once, in T01)

Versions: pinned where ADR-003 decided them; otherwise verify latest stable at install.

| Package                                                    | Where   | Note                                                                  |
| ---------------------------------------------------------- | ------- | --------------------------------------------------------------------- |
| `better-auth` 1.7.x                                        | web     | ADR-003; `@better-auth/cli` as a dev dependency for schema generation |
| `stripe` 23.2.0                                            | web     | ADR-003; used for types, signing and verification even with the fake  |
| `cmdk` 1.1.1                                               | web     | ADR-003; loaded lazily                                                |
| `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` | web     | verify latest stable at install (ADR-021)                             |
| `fractional-indexing`                                      | shared  | verify latest stable at install                                       |
| `react-markdown`                                           | web     | verify latest stable at install; no raw HTML plugin                   |
| `@opentelemetry/api`                                       | web     | verify latest stable at install; no SDK                               |
| `@vercel/functions`                                        | web     | verify at install; pool lifecycle helper if present, otherwise omit   |
| `@axe-core/playwright`, `lighthouse`                       | web dev | Harden phase                                                          |
| `@neondatabase/serverless`                                 | web     | removed (ADR-015)                                                     |

Scripts: `setup` (fill blank local secrets in `.env`, migrate, roles, seed), `db:generate`, `db:migrate` (drizzle-orm migrator, not `drizzle-kit migrate`), `db:setup-roles`, `db:seed`, `evals`, `evals:check`, `evals:record`, `measure:realtime`, `test`, `test:e2e`.

## 8. Environment variables

One `.env` at the repo root, loaded by `src/lib/root-env.ts`; validated lazily by `src/lib/env.ts` (Zod). Flags are read on the server at runtime; none is `NEXT_PUBLIC`.

| Variable                                                            | Used by            | Notes                                                                              |
| ------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                      | scripts only       | owner role: migrations, role setup, seed. Locally it points at Neon (see ADR-028)  |
| `DATABASE_URL_APP`                                                  | runtime            | `teamboard_app`; required                                                          |
| `DATABASE_URL_TEST`                                                 | Vitest, Playwright | owner on local or CI Postgres; non-local hosts are refused                         |
| `PG_PORT`                                                           | docker compose     | per-agent port                                                                     |
| `BETTER_AUTH_SECRET`                                                | runtime            | generated at setup                                                                 |
| `BETTER_AUTH_URL`                                                   | runtime            | optional on Vercel; falls back to `VERCEL_URL`                                     |
| `AUTH_RATE_LIMIT_SIGN_IN_MAX`, `INVITE_RATE_LIMIT_MAX`              | runtime            | defaults 5 per 60 s and 10 per 10 min; raised in e2e                               |
| `ORG_CREATE_`, `BOARD_CREATE_`, `TASK_CREATE_`, `AI_RATE_LIMIT_MAX` | runtime            | defaults 5, 10, 60 and 20 per 10 min and caller (ADR-051); raised in tests and e2e |
| `TASK_EDIT_RATE_LIMIT_MAX`                                          | runtime            | default 300 edits and moves per 10 min and caller (ADR-054); raised likewise       |
| `BILLING_PROVIDER`                                                  | runtime            | `fake` (default, only value on the deploy) or `stripe`                             |
| `BILLING_FAKE_WEBHOOK_SECRET`                                       | runtime            | generated at setup; required when the provider is `fake`                           |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO`    | runtime            | local only, optional                                                               |
| `AI_PROVIDER`                                                       | runtime            | `replay` (default), `claude-cli`, `fake`                                           |
| `CLAUDE_CLI_PATH`                                                   | runtime            | default `claude`; tests point it at a stub                                         |
| `DAILY_LLM_CALL_LIMIT`, `EVAL_DAILY_LLM_CALL_LIMIT`                 | runtime, evals     | defaults 200 and 600                                                               |
| `REALTIME_TRANSPORT`, `REALTIME_POLL_MS`, `REALTIME_STREAM_MAX_MS`  | runtime            | defaults `pg-tail`, 500, 25000                                                     |
| `DEMO_MODE`                                                         | runtime            | `true` on the public synthetic-data demo and in e2e                                |
| `SEED_REFERENCE_DATE`, `SEED_ALLOW_REMOTE`                          | seed               | pinned in tests and e2e; remote seeding is opt-in                                  |
| `E2E_PORT`                                                          | Playwright         | default 3100                                                                       |
| `ANTHROPIC_API_KEY_DEMO`, `OTEL_EXPORTER_OTLP_ENDPOINT`             | unused             | only if the A12 cuts are restored                                                  |

## 9. Testing strategy

| Suite                                        | Where                                        | Proves                                                                                                             | Gates CI                       |
| -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Shared unit                                  | `packages/shared/src/**/*.test.ts`           | permission matrix (every cell), reducer idempotence, ordering, SyncEngine rollback, plan and billing state mapping | yes                            |
| DB catalog and RLS                           | `apps/web/src/db/__tests__`                  | table classes, policies, grants, 0 rows read or written without the right context                                  | yes                            |
| Inventory, isolation (x2 roles), permissions | `server/endpoints/__suites__`                | every endpoint registered, 0 cross-tenant leaks, 4 roles x every endpoint                                          | yes                            |
| Limits race                                  | members, boards and AI budget tests          | 20 concurrent creates at limit minus one, exactly 1 succeeds                                                       | yes                            |
| Webhook idempotency, ordering, tamper        | `server/billing/__suites__`                  | 3 deliveries per event, 20+ shuffled orders, 400 on tamper                                                         | yes                            |
| Billing contract                             | `server/billing/__suites__/contract.test.ts` | fake payloads vs SDK types and fixtures, 6 of 6                                                                    | yes                            |
| Convergence                                  | `server/realtime/__suites__`                 | 2 clients, 200 interleaved mutations, forced disconnects, identical state                                          | yes                            |
| AI validators and citation validity          | `server/ai/*.test.ts`                        | allowlist, citation stripping, repair and fallback                                                                 | yes                            |
| Component tests                              | `src/components/**/*.test.tsx` (jsdom)       | role affordances, optimistic paint, rollback messages, sanitized markdown                                          | yes                            |
| e2e, 3 flows                                 | `apps/web/e2e`                               | the three PRD flows with two or three browser contexts                                                             | yes (job `e2e`)                |
| Evals check                                  | `apps/web/evals`                             | committed held-out scores at or above target, dataset hash matches, deterministic scorers on recordings            | yes (job `evals`)              |
| Lighthouse, axe                              | Harden phase                                 | performance and accessibility budgets                                                                              | yes (jobs `lighthouse`, `e2e`) |
| Live LLM evals                               | local, `claude-cli`                          | NL accuracy, faithfulness, injection                                                                               | no; results are committed      |

Wall-clock numbers (realtime p95, webhook acknowledge p95, replay p95, optimistic paint) are measured and reported; CI asserts a generous bound (2 to 3 times the target) so the gate does not flake, and the real number goes to `docs/build-log.md` and the README.

**Postgres in CI.** Jobs `verify` and `e2e` start a service container with the Compose image (`pgvector/pgvector:pg17`), run `db:migrate` and `db:setup-roles` against it, and export `DATABASE_URL_TEST`. Vitest global setup builds a migrated template database and each worker clones it; tests create their own organizations instead of truncating, so files run in parallel. Tests connect as `teamboard_app` unless a test states otherwise.

**e2e with two browser contexts.** Playwright starts a local production build (`next start`) with `DEMO_MODE=true`, `AI_PROVIDER=replay`, `BILLING_PROVIDER=fake`, raised rate limits and a database seeded with a pinned `SEED_REFERENCE_DATE`. The `sessions(n)` fixture opens `n` isolated `browser.newContext()` instances (separate cookie jars) and signs each in through demo sign-in or sign-up. Each flow owns one organization (flow 1 a new one, flow 2 Acme, flow 3 Globex), so spec files run in parallel while tests inside a file run serially. Flow 1 uses a third context for the foreign-organization 404. Stale-write rollback is forced by aborting one context's event stream with `context.route`. Before ship: 20 consecutive green runs.

## 10. Deployment notes

- Vercel project `teamboard-saas`, root `apps/web`, public demo (Deployment Protection off), no custom domain.
- Neon: the owner URL is used only for `db:migrate`, `db:setup-roles` and the deliberate production seed. `teamboard_app` must be created by the migration, not in the console. Keep the Vercel function region next to the Neon region.
- New Vercel variables at Ship: `DATABASE_URL_APP`, `BILLING_FAKE_WEBHOOK_SECRET`, `DEMO_MODE=true`; `BETTER_AUTH_URL` is optional.
- The events route sets `maxDuration = 60`; streams end at 25 s. Recordings are imported statically, so no file tracing configuration is needed.
- The demo cold path is: Vercel login, sign-in page (static shell), one click, redirect to the seeded board rendered on the server. Target 10 s, measured by hand at Ship.

## 11. Decision index

| Topic                                                                | ADR                |
| -------------------------------------------------------------------- | ------------------ |
| Realtime transport, per-board sequence                               | 012, 013           |
| Auth, organizations, Better Auth HTTP allowlist, transaction binding | 014                |
| RLS, driver, pooling, roles, table classes                           | 015                |
| Stripe scope, webhook processing, fake delivery                      | 016, 017, 018      |
| Demo sign-in                                                         | 019                |
| Plan limits and plan state                                           | 020                |
| Drag and drop, ordering, client data layer                           | 021                |
| Rate limiting                                                        | 022                |
| Evals                                                                | 023                |
| Observability, route handlers                                        | 024                |
| Endpoint kit and inventory                                           | 025                |
| Plan size and A12 cuts                                               | 026                |
| AI guardrails                                                        | 027                |
| MCP server: transport, read-only, org binding                        | 042, 043, 044      |
| Test and seed database safety, frozen files                          | 028                |
| Agent runner, triage approval, evidence, agent evals                 | 045 to 048, 055    |
| Public demo: locks, recorded summary, write limits                   | 049, 050, 051, 054 |
| AI charging without an open transaction                              | 052                |
| Member removal as board events                                       | 053, 056           |
