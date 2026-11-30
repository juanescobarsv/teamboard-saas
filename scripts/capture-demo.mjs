// Captures docs/demo.gif (<= 10 s, <= 3 MB), docs/screenshots/demo-fallback.png and the 60-second
// docs/walkthrough.webm from a RUNNING production build in replay mode (`pnpm demo`).
// Usage: DEMO_URL=http://localhost:3000 pnpm demo:media [gif|video]
// Needs the Playwright chromium (`pnpm exec playwright install chromium`). Encoding is pure
// JavaScript (gifenc + pngjs, pinned devDependencies): no ffmpeg or other system installs.
// Run it against a freshly seeded database: the walkthrough upgrades Globex to Pro, so a second run
// on the same data cannot repeat the plan-limit step (re-run `pnpm db:seed` first).
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import gifenc from "gifenc";
import { PNG } from "pngjs";

const { GIFEncoder, applyPalette, quantize } = gifenc;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.DEMO_URL ?? "http://localhost:3000";
const only = process.argv[2]; // "gif" | "video" | undefined (both)
const VIEW = { width: 1360, height: 820 };
const GIF_W = 800;
const Q4 = "seed-board-acme-q4-launch";
const SENTENCE = "Ship pricing page copy, Mia, due Friday, high priority";
const browser = await chromium.launch();

const stamp = Date.now().toString(36);
async function demoSignIn(page, org, role) {
  await page.context().clearCookies();
  await page.goto(`${base}/sign-in`);
  await page.getByTestId(`demo-${org}-${role}`).waitFor();
}
async function clickDemo(page, org, role) {
  await page.getByTestId(`demo-${org}-${role}`).click();
  await page.waitForURL(/\/boards/);
}
async function openQ4(page) {
  await page.goto(`${base}/boards/${Q4}`);
  await page.getByTestId("connection-status").filter({ hasText: "Live" }).waitFor();
}
async function createTask(page, title) {
  await page.keyboard.press("c");
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  const card = page.getByTestId("task-card").filter({ hasText: title });
  await card.waitFor();
  return card;
}
async function aiDraft(page, pickAssignee) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Type a command").fill("Create task with AI");
  await page.getByRole("option", { name: "Create task with AI" }).click();
  const dialog = page.getByRole("dialog", { name: "Create task with AI" });
  await dialog.getByLabel("Task sentence").fill(SENTENCE);
  await dialog.getByRole("button", { name: "Draft task" }).click();
  await dialog.getByRole("group", { name: "Draft preview" }).waitFor();
  if (pickAssignee) await dialog.getByLabel("Assignee").selectOption({ index: 1 });
  return dialog;
}
async function summary(page) {
  await page.goto(`${base}/boards/${Q4}/summary`);
  await page.getByRole("button", { name: "Generate summary" }).click();
  await page.getByRole("heading", { name: "Highlights" }).waitFor();
}

function toRgba(buf, outW) {
  const src = PNG.sync.read(buf);
  const outH = Math.round((src.height * outW) / src.width);
  const out = new Uint8Array(outW * outH * 4);
  const sx = src.width / outW;
  const sy = src.height / outH;
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let yy = Math.floor(y * sy); yy < Math.min(src.height, Math.ceil((y + 1) * sy)); yy++)
        for (let xx = Math.floor(x * sx); xx < Math.min(src.width, Math.ceil((x + 1) * sx)); xx++) {
          const i = (yy * src.width + xx) * 4;
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
          n++;
        }
      const o = (y * outW + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  return { data: out, width: outW, height: outH };
}

if (only !== "video") {
  const ctx = await browser.newContext({ viewport: VIEW, colorScheme: "light" });
  const page = await ctx.newPage();
  const frames = [];
  const shot = async (name, seconds) => {
    await page.waitForTimeout(400);
    frames.push({ name, png: await page.screenshot(), delay: Math.round(seconds * 1000) });
  };
  await demoSignIn(page, "acme", "owner");
  await shot("sign-in", 1.2);
  await clickDemo(page, "acme", "owner");
  // The replayed summary is keyed on the board's content: take it before anything changes the board.
  await summary(page);
  await shot("summary", 2.0);
  await openQ4(page);
  await shot("board", 1.5);
  await createTask(page, `Review launch checklist ${stamp}`);
  await shot("created", 1.5);
  const dialog = await aiDraft(page, true);
  await shot("ai-draft", 2.2);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.goto(`${base}/audit`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await shot("audit", 1.4);

  const gif = GIFEncoder();
  for (const f of frames) {
    const { data, width, height } = toRgba(f.png, GIF_W);
    const palette = quantize(data, 256);
    gif.writeFrame(applyPalette(data, palette), width, height, { palette, delay: f.delay });
  }
  gif.finish();
  const out = Buffer.from(gif.bytes());
  const total = frames.reduce((s, f) => s + f.delay, 0) / 1000;
  writeFileSync(join(root, "docs/demo.gif"), out);
  writeFileSync(
    join(root, "docs/screenshots/demo-fallback.png"),
    frames.find((f) => f.name === "ai-draft").png,
  );
  console.log(
    `demo.gif: ${(out.length / 1024).toFixed(0)} KB, ${total.toFixed(1)} s, ${frames.length} frames`,
  );
  if (out.length > 3 * 1024 * 1024 || total > 10) throw new Error("demo.gif exceeds 3 MB or 10 s");
  await ctx.close();
}

if (only !== "gif") {
  const tmp = join(root, "docs/.walkthrough-tmp");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  // The recorded window is the second user (Casey); Avery works in an unrecorded window, so the
  // recording shows changes arriving without a reload. Steps and timing follow docs/demo-script.md.
  const ctx = await browser.newContext({
    viewport: VIEW,
    colorScheme: "light",
    recordVideo: { dir: tmp, size: { width: 1360, height: 820 } },
  });
  const other = await browser.newContext({ viewport: { width: 1360, height: 2600 } });
  const page = await ctx.newPage();
  const avery = await other.newPage();
  const hold = (s) => page.waitForTimeout(s * 1000);
  const started = Date.now();

  // Sign-in page, one-click demo as Casey (Acme member), then the weekly summary with its "recording" label.
  await demoSignIn(page, "acme", "member");
  await hold(4);
  await clickDemo(page, "acme", "member");
  await hold(2);
  // The replayed summary is keyed on the board's content, so it comes first, before any change.
  await summary(page);
  await hold(7);
  // 8-20 s: Q4 Launch in two windows; Avery creates a task and drags it, Casey's window follows.
  await openQ4(page);
  await demoSignIn(avery, "acme", "owner");
  await clickDemo(avery, "acme", "owner");
  await openQ4(avery);
  await hold(2);
  const title = `Realtime ${stamp}`;
  const card = await createTask(avery, title);
  await page.getByTestId("task-card").filter({ hasText: title }).waitFor();
  await hold(3);
  const columns = await avery
    .getByTestId("board-column")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-column-id")));
  const handle = card.getByTestId("drag-handle");
  const target = avery
    .locator(`[data-column-id="${columns[1]}"] [data-testid="task-card"]`)
    .first();
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  await avery.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await avery.mouse.down();
  await avery.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await avery.mouse.up();
  await hold(5);
  // 20-30 s: command palette, Create task with AI, first curated sentence, pick an assignee.
  const dialog = await aiDraft(page, true);
  await hold(5);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.waitFor({ state: "hidden" });
  await hold(2);
  // 40-52 s: Gina (Globex owner, Free, at limits): blocked, upgrade, fake checkout, third board.
  await demoSignIn(page, "globex", "owner");
  await clickDemo(page, "globex", "owner");
  await hold(3);
  await page.getByTestId("board-limit-prompt").waitFor();
  await page
    .getByTestId("board-limit-prompt")
    .getByRole("link", { name: "Upgrade your plan" })
    .click();
  await page.waitForURL(/\/billing$/);
  await hold(2);
  await page.getByRole("button", { name: "Upgrade to Pro" }).click();
  await page.waitForURL(/\/billing\/checkout/);
  await hold(1);
  await page.getByRole("button", { name: "Pay with fake card" }).click();
  await page.waitForURL(/\/billing$/, { timeout: 30_000 });
  await page.getByTestId("billing-plan").filter({ hasText: "Pro" }).waitFor();
  await hold(3);
  await page.goto(`${base}/boards`);
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board name").fill(`Third board ${stamp}`);
  await page.getByRole("button", { name: "Create board" }).click();
  await hold(3);
  // 52-60 s: audit log.
  await page.goto(`${base}/audit`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await hold(8);

  await other.close();
  await ctx.close();
  const vid = readdirSync(tmp).find((f) => f.endsWith(".webm"));
  renameSync(join(tmp, vid), join(root, "docs/walkthrough.webm"));
  rmSync(tmp, { recursive: true, force: true });
  const size = statSync(join(root, "docs/walkthrough.webm")).size;
  console.log(
    `walkthrough.webm: ${(size / 1048576).toFixed(2)} MB, ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );
  if (size > 10 * 1048576) throw new Error("walkthrough.webm exceeds 10 MB");
}
await browser.close();
