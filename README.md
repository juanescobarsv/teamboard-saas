# TeamBoard

Multi-tenant B2B team boards: organizations, invitations and roles, a realtime collaborative board, an audit log, plan-based limits with Stripe-shaped billing (local fake by default), and natural-language task creation.

> Status: scaffold (Stage A). Features, demo and metrics land in Stage B. See `docs/prd.md`.

## Run locally

Requirements: Node 22 (`.nvmrc`), pnpm 12, Docker.

```bash
pnpm install
cp .env.example .env          # set DATABASE_URL, e.g. postgres://teamboard:teamboard@localhost:5432/teamboard
docker compose up -d --wait db
pnpm build && pnpm --filter @teamboard/web start   # http://localhost:3000
```

Checks: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`.
