# Retro: TeamBoard v1.0.0

## What worked

- Tenant isolation as top invariant: inventory test + isolation suite + RLS caught a missing org filter (`ai.usage`) in review before merge.
- Reviewer lenses found real defects: three tests that could not fail (vacuous `every()` on an empty list, absence-only e2e check, RLS-masked regression test), and a mocked quota check that proved nothing.
- Hardening gates (axe, Lighthouse, coverage floors, soak with `--repeat-each 20`) found real issues: danger-button contrast, non-repeatable specs.
- Shipped behind Vercel Deployment Protection with a private repo; both are now public. Deployed realtime p95 402 ms (15 moves), local 478 ms over 200.

## What went wrong

- Every parallel PR appended to `docs/build-log.md` and `docs/decisions.md`: a merge conflict on nearly every rebase, plus an ADR number clash (037).
- Agents hit their turn limit (40-80) with no report; work was recoverable only because WIP was pushed.
- Lighthouse board TBT was flaky on CI runners (95-360 ms against a 200 ms budget). Fixed by warm-up, median of 5 and a benchmark-scaled throttle (ADR-039); the throttle is runner-dependent, a known softness.
- A bypass of a red check (`--admin`) was attempted and rightly denied; the gate was fixed instead.
- Branch protection is unavailable on this plan, so merges rely on process.

## Follow-ups

- Per-task build-log files or `merge=union` for append-only docs; reserve ADR numbers per task.
- Reviewers must show each new test can fail. Tenant-filter regression tests must run as the owner role.
- Use the median of per-run benchmarks for the Lighthouse throttle.
