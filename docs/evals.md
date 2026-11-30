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
- **Demo recordings** (`fixtures/llm/replay/*.json`, 16 files, labelled `provider`, `model`, `date`): the six curated sentences (including "Ship pricing page copy, Mia, due Friday, high priority") for each seeded organization, and the week of each of the 4 seeded boards ending at the seed reference instant. Made by `evals/demo.ts` with the real repository and product code on a seeded local database; `demo-recordings.db.test.ts` re-seeds with another reference date and checks every request hits. The app's summary replays only when the summary window ends at the seed reference instant (12:00 UTC on the seed date); a recorded weekday offset ("due Friday") is re-anchored as an offset, so it is exact only on the weekday it was recorded (Sunday).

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
