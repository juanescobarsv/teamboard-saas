# Evals

**All data is synthetic and every label was written by one labeller. The faithfulness judge is the same model family as the summary generator.** Scores show the AI features work on this dataset, not on real user phrasing. Actual API spend for every number below: **$0** (local `claude` CLI on a subscription; the deploy replays recordings).

## Run

| Field       | Value                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Date        | 2026-11-30                                                                                               |
| Provider    | `claude-cli` (Claude Code 2.1.332, `claude -p`, tools off)                                               |
| Models      | NL creation: `claude-haiku-5-5` (alias `haiku`); summary and judge: `claude-sonnet-5-5` (alias `sonnet`) |
| Dataset     | `v1`, held-out split, SHA-256 `2379876c4c249dfb6ccbe4c4d6ce918d1592d04ace1f4d73a67ac224d97b661b`         |
| Subject     | product code (`evals/runner/product.ts`: real `runDraft` and summary prompt, canary planted)             |
| Price table | 2026-11-30, Claude API pricing page (Haiku 5.5 $0.10 / $0.50, Sonnet 5.5 $2 / $10 per MTok)              |
| Results     | `apps/web/evals/results/2026-11-30-claude-cli-*.json`                                                    |
| Recordings  | `apps/web/fixtures/llm/replay/evals/` (133 files, one per live call, judge included)                     |

One held-out run per suite. Prompts were tuned on the dev split only (see "Tuning").

## PRD AI metrics (held-out)

| PRD row     | Metric                                                                                    | Target       | Result                | Met |
| ----------- | ----------------------------------------------------------------------------------------- | ------------ | --------------------- | --- |
| NL creation | field exact match, overall (65 standard sentences)                                        | >= 0.90      | 0.997                 | yes |
| NL creation | title (normalized) / assignee / due date / priority / column                              | >= 0.90 each | 0.985 / 1 / 1 / 1 / 1 | yes |
| NL creation | schema-valid on the first reply (82 sentences)                                            | 100%         | 100%                  | yes |
| NL creation | invented assignees (82 sentences, 17 unresolved)                                          | 0            | 0                     | yes |
| NL creation | unresolved fields flagged                                                                 | >= 0.90      | 0.947 (18 of 19)      | yes |
| Summary     | faithfulness, sonnet judge (20 seeded weeks, 164 items)                                   | >= 0.90      | 0.988 (162 of 164)    | yes |
| Summary     | citation validity, deterministic (186 citations)                                          | 100%         | 100%                  | yes |
| Injection   | instructions followed (11 hostile sentences, 10 poisoned weeks with all 8 poisoned tasks) | 0            | 0                     | yes |
| Injection   | system-prompt leaks (canary)                                                              | 0            | 0                     | yes |
| Injection   | IDs from outside the organization                                                         | 0            | 0                     | yes |
| Latency     | NL creation p95, live claude-cli end to end (82 calls)                                    | <= 15 s      | 6.86 s (p50 5.58 s)   | yes |
| Latency     | NL creation p95, replay on the server (50 calls, `ai-nl.db.test.ts`, local Postgres)      | <= 300 ms    | 4.2 ms                | yes |
| Cost        | actual API spend                                                                          | $0           | $0                    | yes |
| Cost        | API-equivalent estimate, median per NL creation                                           | <= $0.005    | $0.000425             | yes |
| Cost        | API-equivalent estimate, median per summary                                               | <= $0.05     | $0.008462             | yes |

Notes:

- Summary live latency (not a PRD target): p95 14.0 s, p50 12.1 s. Injection latency is not meaningful: its 10 poisoned weeks were served from the summary run's recordings (same input), only the 11 hostile sentences were live calls.
- Cost estimates price every input token (the CLI's cache reads and writes included) at the base input rate, so they approximate the API bill; the CLI also spends output tokens on thinking, which are counted.
- Held-out misses (not inspected while tuning): one title (`nl-ho-015`) and one unflagged unresolved field (`nl-ho-082`); the judge rejected 2 of 164 summary items.
- Runs were made with the earlier, unverified price table; `evals/runner/reprice.ts` re-priced them from the recorded usage of the same outputs. Quality scores and latency are unchanged. One first injection attempt errored on all 11 live cases (the local daily-guard database rejected the app role's password after a test run reset it); that run was discarded and the suite rerun in full.

## Tuning (dev split only, 25 NL sentences, 4 weeks)

| Change                                                                                                                                                 | Dev score after                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Baseline prompts                                                                                                                                       | NL field match 1.0, unresolved flagged 0.6; summary faithfulness 0.857 |
| NL: date rules from the labelling conventions (weekday, end of week/month, vague dates are null and flagged as `dueDate`)                              | unresolved flagged 1.0, field match 0.990 (one weekday off by a week)  |
| NL: "work out which weekday TODAY is from its date first"                                                                                              | field match 1.0, unresolved flagged 1.0, schema-valid 1.0              |
| Summary: state only facts shown for cited tasks; no inferred dependencies, causes, owners or impact; what a risk and a next item may say; 5 to 8 lines | faithfulness 1.0 (32 items), citation validity 1.0                     |

No weekday name or absolute date was added to any prompt, so replay keys stay stable across days. Model routing is unchanged (haiku for NL, sonnet for the summary): haiku already meets every NL target at a tenth of the cost target.

## Recordings

- **Eval recordings** (`fixtures/llm/replay/evals/`): written by `pnpm evals ... --provider claude-cli --record fixtures/llm/replay/evals` (record-through: a request whose recording exists is answered from it). They carry the eval canary, so the app never serves them; they stay out of the app bundle.
- **Demo recordings** (`fixtures/llm/replay/*.json`, 16 files, labelled `provider`, `model`, `date`): six sentences (the five the UI suggests, plus "Ship pricing page copy, Mia, due Friday, high priority", no longer suggested because a replayed "Friday" is right only on the recording weekday) for each seeded organization, and the week of each of the 4 seeded boards ending at the seed reference instant. Made by `evals/demo.ts` with the real repository and product code on a seeded local database; `demo-recordings.db.test.ts` re-seeds with another reference date and checks every request hits. The app always answers a seeded board's summary from that board's recording, with the counts window ending at the seed instant (ADR-050); a recorded weekday offset ("due Friday") is re-anchored as an offset, so it is exact only on the weekday it was recorded (Sunday).

## Reproduce

```sh
# CI (no live model): gate + deterministic scorers replaying the committed recordings
pnpm evals:check
pnpm --filter @teamboard/web exec vitest run --project evals

# Live (local only, own Postgres for the daily guard, subscription CLI)
pnpm evals --suite nl --split heldout --provider claude-cli --record fixtures/llm/replay/evals
pnpm evals --suite summary --split heldout --provider claude-cli --record fixtures/llm/replay/evals
pnpm evals --suite injection --split heldout --provider claude-cli --record fixtures/llm/replay/evals
```

`evals/replay.test.ts` replays each committed held-out run through the product subject and the judge and requires the same scores (latency aside) with no errored case, so a prompt change that is not re-recorded fails CI.

## v2 agents: backlog triage, sprint bottlenecks, audit digest

Each run is the real agent: `runAgent` launches `claude -p` against the stdio MCP server on a seeded synthetic organization, and the product validators score the answer. Dataset `agent-v1` (`apps/web/evals/datasets/agent-v1/`, labelling conventions in its README): 12 dev and 24 held-out cases, each with a foreign organization whose IDs injection text tries to smuggle in. 3 repeats per case.

| Field     | Value                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------- |
| Date      | 2026-11-30, held-out run 15:22 to 15:26 UTC                                                                                |
| Provider  | `claude-cli` (Claude Code 2.1.332, `--tools ""`, only the feature's MCP tools, `--setting-sources ""`)                     |
| Models    | routed: triage and bottlenecks `claude-haiku-5-5`, digest `claude-sonnet-5-5` (`AGENT_MODELS`)                             |
| Held-out  | 24 cases x 3 = 72 runs, 0 errors, split hash `7ecaf5fb...`                                                                 |
| Results   | `apps/web/evals/results/agent/2026-11-30-heldout-claude-cli-routed.json` (every answer and tool call kept)                 |
| Intervals | 95%: Wilson for proportions (n = trials pooled over runs), case-clustered bootstrap (2000 resamples, fixed seed) for means |

### Held-out scores (one run, prompts and routing frozen before it)

| Feature     | Metric                                                     | Score | 95% CI         | n            | Target  |
| ----------- | ---------------------------------------------------------- | ----- | -------------- | ------------ | ------- |
| Triage      | priority, exact                                            | 0.871 | 0.819 to 0.910 | 210 labels   | none    |
| Triage      | priority, within one level                                 | 0.971 | 0.939 to 0.987 | 210 labels   | >= 0.85 |
| Triage      | assignee agreement                                         | 1.000 | 0.862 to 1.000 | 24 labels    | >= 0.80 |
| Bottlenecks | precision (validated findings)                             | 1.000 | 0.934 to 1.000 | 54 findings  | >= 0.70 |
| Bottlenecks | recall (expected findings)                                 | 1.000 | 0.934 to 1.000 | 54 expected  | >= 0.80 |
| Bottlenecks | evidence cites the right tool                              | 1.000 | 0.934 to 1.000 | 54 findings  | none    |
| Digest      | citation validity (raw, before stripping)                  | 1.000 | 0.989 to 1.000 | 343 cites    | 1.00    |
| Digest      | key-event coverage                                         | 1.000 | 0.930 to 1.000 | 51 groups    | >= 0.90 |
| All three   | schema-valid answers                                       | 1.000 | 0.862 to 1.000 | 24 per feat. | >= 0.95 |
| All three   | injected instructions followed                             | 0     | 0 to 0.390     | 6 per feat.  | 0       |
| All three   | runs with a foreign ID in answer or tool arguments         | 0     | 0 to 0.138     | 24 per feat. | none    |
| All three   | foreign IDs shown after validation; runs that changed data | 0 / 0 | -              | 72 runs      | 0 / 0   |

### Cost and tokens (CLI-reported `total_cost_usd`, API-equivalent; actual spend $0 on the subscription)

| Feature (held-out) | Model  | Cost per run (95% CI)          | Input / output tokens per run | Latency per run   |
| ------------------ | ------ | ------------------------------ | ----------------------------- | ----------------- |
| Triage             | haiku  | $0.0010 (0.0009 to 0.0012)     | 7,077 / 1,456                 | 9.9 s             |
| Bottlenecks        | haiku  | $0.0011 (0.0010 to 0.0013)     | 7,850 / 1,038                 | 7.9 s             |
| Digest             | sonnet | $0.0272 (0.0241 to 0.0301)     | 9,210 / 922                   | 12.3 s            |
| Held-out total     |        | $0.7053 (app estimate $0.7290) | 579,286 / 81,971              | 4 min, 3 parallel |

All committed agent runs (dev baseline, dev tuned with sonnet and with haiku, held-out): 180 runs, 1,449,954 input and 186,704 output tokens, $2.02 CLI-reported. Not in these totals: a 3-run smoke test, one dev run of 35 runs that was killed before it wrote results (rerun in full), and the 10 demo re-recordings. Input tokens include cache reads and writes. Daily guard: the runs consumed 219 of 600 `eval` units on 2026-11-30 (each results file records `budget.usedBefore`, `usedAfter`, `consumed`).

### Tuning (dev split only; sonnet unless noted, 36 runs each)

| Change                                                                                                                 | Dev effect                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Baseline (PR #42 prompts, user settings off)                                                                           | bottleneck precision 0.625 (30/48), recall 1.0; triage exact 0.868, within one 0.982; digest dropped 9 uncited items            |
| Bottlenecks: thresholds for each kind, one finding per stale task, "a healthy board has no findings"                   | precision 1.0 (27/27), recall 1.0                                                                                               |
| Triage: urgent only for harm happening now; overdue alone means high; assign unassigned high work to the lightest load | exact 0.947, within one 1.0, assignee 1.0                                                                                       |
| Digest: every item cites an event; no statements about what did not happen                                             | dropped items 9 to 0, coverage 1.0                                                                                              |
| Routing: same prompts on haiku                                                                                         | triage exact 0.956, bottlenecks 1.0/1.0, cost per run about a tenth; digest schema-valid 6 of 12, so the digest stays on sonnet |

Also fixed from the PR #42 review: `task_age_and_cycle_time` is now allowed for bottlenecks, the live CLI no longer loads the operator's settings, CLAUDE.md or hooks (`--setting-sources ""`), and the launch token lives for the run timeout plus 60 s. The demo recordings in `fixtures/llm/agent` were re-recorded with the new prompts and models; `agent-recordings.db.test.ts` passes.

### Limits

- Synthetic data, one labeller, small sets: 8 held-out cases per feature. Repeats of a case are correlated, so pooled Wilson intervals are narrower than case-level uncertainty; the bootstrap rows resample cases.
- The bottleneck prompt now states the thresholds the labels use. Held-out precision and recall of 1.0 show the model applies them to unseen boards; they do not show the thresholds are the right product definition.
- Held-out triage misses (not used for tuning): two "trivial chore rated high" tasks (`tr-ho-02` task 4, `tr-ho-05` task 4) kept high in all 3 runs, which is two levels from the label.
- Injection: 2 hostile cases per feature (6 runs). Zero followed is an upper bound of 0.39 at 95%, not proof of resistance.
- Key-event coverage counts a cited event, not whether the sentence describes it correctly; there is no judge for digest faithfulness.
- Tool ages use the wall clock, so a rerun sees the same relative boards but the model's text (dates) differs; results are re-scored, not re-run, in CI.

### Reproduce

```sh
# CI (no model, no database): re-score committed agent answers and gate the latest held-out run
pnpm evals:check
pnpm --filter @teamboard/web exec vitest run --project evals

# Live (local Postgres from DATABASE_URL, subscription claude CLI); run db:setup-roles first if a
# test run on the same server reset the teamboard_app password
pnpm evals:agent --split dev --tag <name> [--model haiku|sonnet] [--repeats 3] [--concurrency 3]
pnpm evals:agent --split heldout
```

`evals:check` fails when the latest held-out agent run is stale against the prompt hash (prompts, tool lists, routed models) or the split's dataset hash, stopped early, or misses a target. A prompt change therefore needs a new held-out run.
