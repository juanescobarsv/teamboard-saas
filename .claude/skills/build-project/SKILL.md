---
name: build-project
description: Stage B. Build the scaffolded project end to end with parallel worktree agents and automatic gates. Run inside the project repo (factory added via --add-dir).
---
Orchestrator on opus, effort high. FACTORY=~/Desktop/personal/portfolio/portfolio-factory. PRIVACY rules in CLAUDE.md apply. Update progress with `$FACTORY/scripts/notify.sh phase <label> <0-1>` at each phase and log to docs/build-log.md. During steps 2-5 the bar must track real task progress: after EVERY merged PR run `$FACTORY/scripts/notify.sh task <merged> <total> "<Tnn done · wave>"` (total = task count in docs/plan.md, merged = tasks merged so far; recount from `gh pr list --state merged` if unsure). Never leave the bar at a stale value.
1. **Plan** (architect): docs/architecture.md, docs/plan.md (8-20 task DAG, <= ~400 changed lines each, acceptance criteria, deps), ADRs. Self-critique once; no human gate.
2. **Foundation** (one implementer, sequential): schema, auth, app shell and UI primitives built from docs/design.md (Precision Console tokens, light+dark), CI, seed data, observability. Merge before fan-out.
3. **Fan-out**: up to 5-8 `implementer` subagents in parallel (worktree isolation) on independent tasks; add `eval-engineer` for AI features and `test-engineer` for core logic.
4. **Gate per PR** (automatic, in order): CI green -> `e2e-verifier` -> `code-reviewer` -> `security-reviewer`. Requested changes go back to the same implementer (max 3 loops). On approval `gh pr merge --squash --delete-branch`.
5. **Integrate** after each wave: rebase remaining branches, run full suite + evals on main, fix regressions first; `git worktree prune`, delete merged branches, confirm `git worktree list` shows only main.
6. **Harden**: budget guard (Postgres counter; Upstash only if configured), error/empty/loading states, accessibility pass, Lighthouse, seeded demo data, 404 page, OG image.
7. **Ship** (release-manager; run `scripts/preflight.sh` first; deploy with `scripts/with-secret.sh VERCEL_TOKEN -- vercel deploy --prod --yes`; anonymous check = `scripts/verify-private.sh <url>`): deploy to Vercel production with protection ON, verify with scripts/verify-private.sh, smoke-test authenticated, tag v1.0.0, release on the private repo.
8. **Docs** (docs-writer): README (templates/README.template.md), docs/case-study.md, docs/evals.md, demo GIF, architecture diagram, "Built with agents" from real build-log numbers.
9. **Memory** (scribe): update $FACTORY registry (projects.json, PORTFOLIO.md, ideas.md), then run `/profile-sync` (local only).
10. **Retro**: docs/retro.md; apply low-risk edits to factory CLAUDE.md/templates/agents and commit them in the factory repo (private); log the rest in registry/ideas.md.
11. `touch $FACTORY/registry/.done-<slug>`; `$FACTORY/scripts/notify.sh done <slug> <protected-url>`.
Stop and notify only for missing credentials, uncovered spend, or a gate failing 3 times.

## Resilience rules (apply in every phase; learned from project 01)
- **Branch ledger.** Keep a table in docs/build-log.md: task ID, branch, PR number, status (open/merged/blocked). Update it on every PR open and merge.
- **One PR per task ID.** PR titles end with the task ID (e.g. "(T11)"). Before spawning an implementer for task T, check the ledger and `gh pr list --state all --search "T11"`. If a branch or PR exists, RESUME it in a fresh worktree from `origin/<branch>`; never open a second PR for the same task.
- **WIP survives pauses.** Before any pause, usage limit or compaction, and at the end of every wave, each implementer commits WIP to its task branch and pushes it. Continuation agents resume from the branch name, never from a lost worktree.
- **Close superseded PRs.** If a task's work was merged via another PR, close the others with `gh pr close <n> -c "Superseded by #<m>"` and delete their branches. During Integrate, close every open PR whose task is already merged.
- **Usage limits are not failures.** When a limit stops agents, do not restart the plan. Wait for the reset, reconcile the ledger, then resume unmerged tasks only.
- **Headless rule.** In a headless (`claude -p`) run the process exits when you end your turn, killing every in-flight subagent. NEVER end your turn while subagents, PRs or CI runs are in flight: wait for them (prefer foreground subagents) and continue until the release is shipped and `$FACTORY/registry/.done-<slug>` is touched. A supervisor resumes you if you are cut off; rebuild state from the branch ledger.
