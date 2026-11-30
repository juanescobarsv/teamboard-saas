# Security policy

This repository is private. If you have access and find a vulnerability, report it privately and do not open a public issue or pull request.

- Use GitHub's private vulnerability reporting (Security tab, "Report a vulnerability") or message the owner on LinkedIn: https://www.linkedin.com/in/juanescobarsv/
- Include the affected route, server action or package, steps to reproduce and the impact. Never include real secrets or tokens.
- Expect an acknowledgement within a few days. There is no bug bounty.

Scope notes: tenant isolation is enforced twice (tenant-scoped repository plus Postgres row-level security, [ADR-015](docs/decisions.md)) and covered by an isolation suite; billing webhooks verify the signature on the raw body ([ADR-018](docs/decisions.md)); task text is untrusted input to the model; the deployment sits behind Vercel Deployment Protection. `DEMO_MODE` must never be on for an unprotected deployment. All data is synthetic. Never commit secrets; `.env` is gitignored.
