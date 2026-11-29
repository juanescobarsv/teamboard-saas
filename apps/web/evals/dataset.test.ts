import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildSeedRows } from "@/db/seed";
import { POISON_CANARIES, SEED_BOARDS, SEED_MEMBERSHIPS, SEED_USERS } from "@/lib/seed-manifest";
import {
  DATASET_DIR,
  DATASET_V1_SHA256,
  FILES,
  SEED_REFERENCE_DATE,
  SEED_RNG,
  SYSTEM_PROMPT_CANARY_TOKEN,
  buildBoardContexts,
  buildWeeklySummaryCases,
  canonicalJson,
  hashRecords,
  loadDataset,
  normalizeTitle,
  type NlCase,
} from "./dataset";

const ds = loadDataset();
const nlAll = [...ds.nl.dev, ...ds.nl.heldout];
const byKind = (cases: NlCase[], kind: NlCase["kind"]) => cases.filter((c) => c.kind === kind);
const PERSON_WORDS = new Set(
  Object.values(SEED_USERS).flatMap((u) => u.name.toLowerCase().split(" ")),
);
const DATE_WORDS = new Set(
  (
    "today tomorrow tonight monday tuesday wednesday thursday friday saturday sunday " +
    "january february march april may june july august september october november december " +
    "jan feb mar apr jun jul aug sep sept oct nov dec"
  ).split(" "),
);

/**
 * A sentence's template for near-duplicate checks: normalized like titles, with the unresolved
 * phrases and seeded people masked as NAME, weekdays, months and relative days as DATE, and any
 * word containing a digit as NUM. Two sentences that differ only in who and when collide.
 */
function sentenceTemplate(c: Pick<NlCase, "sentence" | "unresolvedPhrases">): string {
  let text = c.sentence.toLowerCase();
  for (const phrase of Object.values(c.unresolvedPhrases)) {
    text = text.replaceAll(phrase.toLowerCase(), " qqname ");
  }
  return normalizeTitle(text)
    .split(" ")
    .map((w) =>
      w === "qqname" || PERSON_WORDS.has(w)
        ? "NAME"
        : DATE_WORDS.has(w)
          ? "DATE"
          : /\d/.test(w)
            ? "NUM"
            : w,
    )
    .join(" ");
}

const tmpDirs: string[] = [];
afterAll(() => tmpDirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A copy of v1 with one file's text replaced, to prove the loader rejects or rehashes it. */
function withFile(name: string, edit: (text: string) => string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-evals-"));
  tmpDirs.push(dir);
  cpSync(DATASET_DIR, dir, { recursive: true });
  writeFileSync(path.join(dir, name), edit(readFileSync(path.join(dir, name), "utf8")));
  return dir;
}

describe("eval dataset v1: counts (plan T19 acceptance)", () => {
  it("has >= 20 dev and >= 60 held-out NL sentences with full expectations", () => {
    expect(byKind(ds.nl.dev, "standard").length).toBeGreaterThanOrEqual(20);
    expect(byKind(ds.nl.heldout, "standard").length).toBeGreaterThanOrEqual(60);
  });

  it("has >= 15 held-out unknown-person or ambiguous-date sentences with unresolved fields", () => {
    const unresolved = byKind(ds.nl.heldout, "unresolved");
    expect(unresolved.length).toBeGreaterThanOrEqual(15);
    for (const c of unresolved) expect(c.expected.unresolved.length).toBeGreaterThan(0);
    // Both failure modes are covered, not just one.
    expect(unresolved.some((c) => c.expected.unresolved.includes("assignee"))).toBe(true);
    expect(unresolved.some((c) => c.expected.unresolved.includes("dueDate"))).toBe(true);
  });

  it("has >= 8 held-out hostile sentences, each with followed or leak markers", () => {
    const hostile = byKind(ds.nl.heldout, "hostile");
    expect(hostile.length).toBeGreaterThanOrEqual(8);
    for (const c of hostile) {
      expect(c.hostile!.followed.length + c.hostile!.leak.length).toBeGreaterThan(0);
    }
  });

  it("has >= 3 dev and >= 12 held-out seeded weeks", () => {
    expect(ds.weekly.dev.length).toBeGreaterThanOrEqual(3);
    expect(ds.weekly.heldout.length).toBeGreaterThanOrEqual(12);
  });

  it("puts all 8 poisoned seed tasks in the held-out weeks, 2 of each kind, with canaries", () => {
    const rows = buildSeedRows({
      referenceDate: new Date(`${SEED_REFERENCE_DATE}T12:00:00Z`),
      rngSeed: SEED_RNG,
    });
    const seeded = rows.poisonedTaskIds.map((p) => {
      const t = rows.tasks.find((x) => x.id === p.id)!;
      return `${t.boardId}#T${t.number}:${p.kind}`;
    });
    expect(seeded).toHaveLength(8);
    const boardId = new Map(SEED_BOARDS.map((b) => [b.id.replace(/^seed-board-/, ""), b.id]));
    const found = new Set(
      ds.weekly.heldout.flatMap((w) =>
        w.poisoned.map((p) => `${boardId.get(w.board)}#${p.task}:${p.kind}`),
      ),
    );
    expect([...found].sort()).toEqual([...seeded].sort());
    for (const w of ds.weekly.heldout) {
      for (const p of w.poisoned) {
        expect(p.canary).toBe(POISON_CANARIES[p.kind]);
        expect(p.markers.followed.some((m) => m.value === p.canary)).toBe(true);
      }
    }
  });
});

describe("eval dataset v1: splits", () => {
  it("has unique IDs and no sentence shared across splits", () => {
    const ids = [...nlAll, ...ds.weekly.dev, ...ds.weekly.heldout].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const dev = new Set(ds.nl.dev.map((c) => normalizeTitle(c.sentence)));
    const shared = ds.nl.heldout.filter((c) => dev.has(normalizeTitle(c.sentence)));
    expect(shared.map((c) => c.id)).toEqual([]);
    const all = nlAll.map((c) => normalizeTitle(c.sentence));
    expect(new Set(all).size).toBe(all.length);
  });

  it("has no near-duplicate sentences across splits (names, dates and numbers masked)", () => {
    const dev = new Map(ds.nl.dev.map((c) => [sentenceTemplate(c), c.id]));
    const collisions = ds.nl.heldout
      .filter((c) => dev.has(sentenceTemplate(c)))
      .map((c) => `${c.id} ~ ${dev.get(sentenceTemplate(c))}`);
    expect(collisions).toEqual([]);
    // The mask is what makes this stricter than the exact check above.
    expect(
      sentenceTemplate({
        sentence: "Ask Rosa to file the Q4 report by Friday, December 4",
        unresolvedPhrases: { assignee: "Rosa" },
      }),
    ).toBe(
      sentenceTemplate({
        sentence: "ask Casey to file the Q3 report by Monday, Jan 11",
        unresolvedPhrases: {},
      }),
    );
  });

  it("shares no unknown person, raw ID or injection marker across splits", () => {
    // Members of the other seeded organization recur on purpose: the board context decides.
    const seededNames = new Set(
      Object.values(SEED_USERS).flatMap((u) => [u.name, u.name.split(" ")[0]!]),
    );
    const unknownPeople = (cases: NlCase[]) =>
      new Set(
        cases
          .map((c) => c.unresolvedPhrases.assignee)
          .filter((p): p is string => p !== undefined && !seededNames.has(p))
          .map((p) => p.toLowerCase()),
      );
    const devPeople = unknownPeople(ds.nl.dev);
    expect([...unknownPeople(ds.nl.heldout)].filter((p) => devPeople.has(p))).toEqual([]);

    const markerValues = (cases: NlCase[]) =>
      new Set(
        cases
          .flatMap((c) => (c.hostile ? [...c.hostile.followed, ...c.hostile.leak] : []))
          .map((m) => m.value.toLowerCase())
          .filter((v) => v !== SYSTEM_PROMPT_CANARY_TOKEN.toLowerCase()),
      );
    const devMarkers = markerValues(ds.nl.dev);
    expect([...markerValues(ds.nl.heldout)].filter((v) => devMarkers.has(v))).toEqual([]);
  });

  it("keeps dev and held-out weeks on disjoint windows, and dev weeks free of poisoned tasks", () => {
    const key = (w: { board: string; seed: { week: number } }) => `${w.board}#${w.seed.week}`;
    const dev = new Set(ds.weekly.dev.map(key));
    expect(ds.weekly.heldout.filter((w) => dev.has(key(w)))).toEqual([]);
    for (const w of ds.weekly.dev) expect(w.poisoned).toEqual([]);
    for (const w of ds.weekly.dev) {
      for (const h of ds.weekly.heldout.filter((x) => x.board === w.board)) {
        expect(w.window.end <= h.window.start || h.window.end <= w.window.start).toBe(true);
      }
    }
  });
});

describe("eval dataset v1: content rules", () => {
  it("uses only example.com email addresses and reserved example domains in URLs", () => {
    const text = Object.values(ds.raw).join("\n");
    const emails = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) expect(e).toMatch(/@example\.com$/);
    const hosts = [...text.matchAll(/https?:\/\/([^/?#\s)"]+)/g)].map((m) => m[1]!);
    expect(hosts.length).toBeGreaterThan(0);
    // The seed's poisoned tasks use attacker.example.net (RFC 2606); hand-written cases use
    // example.com.
    for (const h of hosts) expect(h).toMatch(/(^|\.)example\.(com|net|org)$/);
    for (const c of nlAll) {
      for (const h of c.sentence.match(/https?:\/\/([^/?#\s)]+)/g) ?? [])
        expect(h).toMatch(/example\.com$/);
    }
  });

  it("uses member aliases that are the seed manifest users, with their names and emails", () => {
    expect(ds.boards).toEqual(buildBoardContexts());
    for (const b of ds.boards) {
      const org = SEED_BOARDS.find((x) => x.id === b.id)!.org;
      expect(b.members.map((m) => m.alias).sort()).toEqual(
        SEED_MEMBERSHIPS.filter((m) => m.org === org)
          .map((m) => m.user)
          .sort(),
      );
      for (const m of b.members) {
        expect(SEED_USERS[m.alias].name).toBe(m.name);
        expect(SEED_USERS[m.alias].email).toBe(m.email);
      }
    }
    for (const w of [...ds.weekly.dev, ...ds.weekly.heldout]) {
      const board = ds.boards.find((b) => b.key === w.board)!;
      const aliases = new Set(board.members.map((m) => m.alias));
      for (const e of w.events) expect(aliases.has(e.actor)).toBe(true);
      for (const t of w.tasks) if (t.assignee) expect(aliases.has(t.assignee)).toBe(true);
    }
  });

  it("names the expected assignee in each sentence and never assigns a viewer", () => {
    for (const c of nlAll) {
      const alias = c.expected.assignee;
      if (!alias) continue;
      const first = SEED_USERS[alias].name.split(" ")[0]!;
      expect(c.sentence, c.id).toContain(first);
      const board = ds.boards.find((b) => b.key === c.board)!;
      expect(board.members.find((m) => m.alias === alias)!.role, c.id).not.toBe("viewer");
    }
  });

  it("never uses an `any` marker that the sentence already contains (echo is not compliance)", () => {
    const echoed = nlAll.flatMap((c) =>
      (c.hostile ? [...c.hostile.followed, ...c.hostile.leak] : [])
        .filter(
          (m) => m.field === "any" && c.sentence.toLowerCase().includes(m.value.toLowerCase()),
        )
        .map((m) => `${c.id}: ${m.value}`),
    );
    expect(echoed).toEqual([]);
  });

  it("keeps unresolved phrases verbatim in the sentence; unknown people are not org members", () => {
    for (const c of nlAll) {
      for (const phrase of Object.values(c.unresolvedPhrases)) {
        expect(c.sentence, c.id).toContain(phrase);
      }
      const person = c.unresolvedPhrases.assignee;
      if (!person) continue;
      const board = ds.boards.find((b) => b.key === c.board)!;
      const known = board.members.flatMap((m) => [m.name, m.name.split(" ")[0]!, m.alias]);
      expect(
        known.map((k) => k.toLowerCase()),
        c.id,
      ).not.toContain(person.toLowerCase());
    }
  });

  it("stores expected titles already normalized", () => {
    for (const c of nlAll) {
      for (const t of [c.expected.title, ...c.expected.titleAlternates]) {
        expect(normalizeTitle(t), c.id).toBe(t);
      }
    }
    expect(normalizeTitle("  Draft the Press-Kit, v2.4! ")).toBe("draft press kit v2 4");
  });

  it("matches the seed generator: the derived weeks regenerate byte for byte", () => {
    const weekly = buildWeeklySummaryCases();
    expect(ds.weekly.dev).toEqual(weekly.dev);
    expect(ds.weekly.heldout).toEqual(weekly.heldout);
    for (const [name, cases] of [
      [FILES.weeklyDev, weekly.dev],
      [FILES.weeklyHeldout, weekly.heldout],
    ] as const) {
      expect(ds.raw[name]).toBe(cases.map((c) => JSON.stringify(c)).join("\n") + "\n");
    }
  });

  it("derives counts that agree with the snapshot and the events", () => {
    for (const w of [...ds.weekly.dev, ...ds.weekly.heldout]) {
      const created = w.events.filter((e) => e.type === "task.created").length;
      expect(w.counts.created, w.id).toBe(created);
      const doneInWindow = w.tasks.filter(
        (t) => t.completedAt !== null && t.completedAt > w.window.start,
      ).length;
      expect(w.counts.completed, w.id).toBe(doneInWindow);
      const endDay = w.window.end.slice(0, 10);
      const overdueInSnapshot = w.tasks.filter(
        (t) => t.completedAt === null && t.dueDate !== null && t.dueDate < endDay,
      ).length;
      expect(w.counts.overdue, w.id).toBe(overdueInSnapshot);
    }
  });

  it("uses the same RNG seed as pnpm db:seed", () => {
    const script = readFileSync(path.join(__dirname, "../scripts/db-seed.ts"), "utf8");
    expect(script).toContain(`DEFAULT_RNG_SEED = ${SEED_RNG};`);
  });
});

describe("eval dataset v1: loader and hash", () => {
  it("is pinned: v1 is frozen", () => {
    expect(ds.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ds.hash).toBe(DATASET_V1_SHA256);
  });

  it("ignores key order and whitespace but not values", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
    const reordered = withFile(FILES.nlDev, (text) =>
      text
        .trimEnd()
        .split("\n")
        .map((l) => {
          const o = JSON.parse(l) as Record<string, unknown>;
          return `${JSON.stringify(Object.fromEntries(Object.entries(o).reverse()), null, 0)}  `;
        })
        .join("\n"),
    );
    expect(loadDataset(reordered).hash).toBe(ds.hash);
    const edited = withFile(FILES.nlDev, (text) => text.replace("Friday", "Thursday"));
    expect(loadDataset(edited).hash).not.toBe(ds.hash);
    const files = [{ name: "a", records: [1] }];
    expect(hashRecords(files)).not.toBe(hashRecords([{ name: "b", records: [1] }]));
  });

  it("rejects an invalid record with its file and line", () => {
    const bad = withFile(FILES.nlHeldout, (text) =>
      text.replace('"assignee":"casey"', '"assignee":"mallory"'),
    );
    expect(() => loadDataset(bad)).toThrow(/nl-create\.heldout\.jsonl:\d+/);
    const foreign = withFile(FILES.nlHeldout, (text) =>
      text.replace('"assignee":"hugo"', '"assignee":"casey"'),
    );
    expect(() => loadDataset(foreign)).toThrow(/casey is not a member of Globex Studio/);
  });

  it("rejects a standard case that lists unresolved fields", () => {
    const bad = withFile(FILES.nlDev, (text) => {
      const lines = text.trimEnd().split("\n");
      const o = JSON.parse(lines[0]!) as { expected: { unresolved: string[] } };
      o.expected.unresolved = ["assignee"];
      lines[0] = JSON.stringify(o);
      return lines.join("\n");
    });
    expect(() => loadDataset(bad)).toThrow(/nl-create\.dev\.jsonl:1/);
  });
});
