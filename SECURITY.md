# Security policy

This repository is public. If you find a vulnerability, report it privately and do not open a public issue or pull request.

- Message the owner on LinkedIn: https://www.linkedin.com/in/juanescobarsv/
- Include the affected route, server action or package, steps to reproduce and the impact. Never include real secrets or tokens.
- Expect an acknowledgement within a few days. There is no bug bounty.

Scope notes: tenant isolation is enforced twice (an organization filter in every query plus Postgres row-level security, [ADR-015](docs/decisions.md); the auth tables for organizations, members and invitations have only the filter) and covered by an isolation suite; billing webhooks verify the signature on the raw body ([ADR-018](docs/decisions.md)); task text is untrusted input to the model; all data is synthetic. Never commit secrets; `.env` is gitignored.

The live demo is public and runs with `DEMO_MODE=true`, so anyone can sign in as a seeded user, owners included. That is intended. The server refuses to delete the seeded organizations or to change their members, invitations and seeded board names, and the seeded users cannot create or join other organizations ([ADR-049 and ADR-051](docs/decisions.md)); tasks, new boards, AI runs and fake billing stay writable and shared by all visitors. A way around those locks, or any access from one organization to another, is a vulnerability. Do not turn `DEMO_MODE` on for a deployment that holds real data, and do not enter personal data in the demo.
