# Demo recording script (about 60 seconds)

No GIF or video is committed: the build environment had no screen recorder, and the live demo is behind Vercel login. To record one locally, follow "Run locally" in the README with `DEMO_MODE=true`, then record at 1360 px wide, light theme, and save as `docs/demo.gif` or `docs/walkthrough.webm`. Keep it synthetic-data only.

1. (0-8 s) Sign-in page: one-click demo as Avery (Acme owner). Show the "synthetic data" label.
2. (8-20 s) Open Q4 Launch in two windows (Avery and Casey). In window 1 press `c`, create a task, drag it to another column; window 2 shows both changes without a reload.
3. (20-30 s) Cmd/Ctrl+K, "Create task with AI", the first curated sentence. Show the preview with the unresolved assignee left empty, pick Casey, confirm.
4. (30-40 s) Weekly summary page: lines render as they stream; follow a citation to its task. Label "recording" is visible.
5. (40-52 s) Sign out, sign in as Gina (Globex owner, Free, at limits): "New board" is blocked with the upgrade prompt; Upgrade, fake checkout, plan becomes Pro, third board created.
6. (52-60 s) Audit log: the last actions listed. End on the README tenant isolation matrix.
