# Demo recording script (about 60 seconds)

The committed recordings are `docs/demo.gif` (10 s, GIF for the README) and `docs/walkthrough.webm` (about 58 s, Playwright video), both produced by `scripts/capture-demo.mjs` from a production build in replay mode with synthetic data only. To re-record: run `pnpm demo`, reseed the database (`pnpm db:seed` with the same `SEED_REFERENCE_DATE`; the walkthrough upgrades Globex to Pro, and the replayed summary only matches an unchanged board), then `DEMO_URL=http://localhost:3000 pnpm demo:media`. Viewport 1360 px wide, light theme. The recorded window is Casey; Avery works in a second, unrecorded window so changes arrive without a reload.

Order note: the replayed weekly summary is keyed on the board content, so it is shown first, before any task changes the board.

1. (0-9 s) Sign-in page with the "synthetic data" label: one-click demo as Casey (Acme member), then the weekly summary of Q4 Launch: counts, highlights with citations, the "recording" label.
2. (9-22 s) Open Q4 Launch in two windows (Casey and Avery). Avery creates a task with `c` and drags it to another column; Casey's window shows both changes without a reload.
3. (22-30 s) Cmd/Ctrl+K, "Create task with AI", the first curated sentence. Show the preview with the unresolved assignee left empty, pick one, confirm.
4. (30-48 s) Sign out, sign in as Gina (Globex owner, Free, at limits): "New board" is blocked with the upgrade prompt; Upgrade, fake checkout, plan becomes Pro, third board created.
5. (48-58 s) Audit log: the last actions listed.
