import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertLocalDatabaseUrl,
  createTestDatabase,
  dbAvailable,
  type TestDatabase,
} from "./db-harness";
import { fulfilled, raceN, rejected } from "./race";

describe("harness safety", () => {
  it.each([
    "postgres://u:p@ep-cool-123.us-east-2.aws.neon.tech/db",
    "postgres://u:p@db.example.com:5432/db",
    "postgres://u:p@10.0.0.5:5432/db",
    "postgres://u:p@localhost:5432/db?host=remote-db.example.com",
    "postgres://u:p@127.0.0.1/db?host=remote-db.example.com&port=6543",
    "postgres://u:p@localhost:5432/db?hostaddr=203.0.113.9",
  ])("refuses non-local host %s", (url) => {
    expect(() => assertLocalDatabaseUrl(url)).toThrow(/non-local host/);
  });

  it.each([
    "postgres://u:p@localhost:5443/db",
    "postgres://u:p@127.0.0.1/db",
    "postgres://u:p@[::1]/db",
  ])("accepts local host %s", (url) => {
    expect(() => assertLocalDatabaseUrl(url)).not.toThrow();
  });

  it("refuses garbage", () => {
    expect(() => assertLocalDatabaseUrl("not a url")).toThrow();
  });
});

describe("raceN", () => {
  it("runs n calls concurrently and reports fulfilled and rejected", async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await raceN(8, async (i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      if (i % 4 === 0) throw new Error(`boom ${i}`);
      return i;
    });
    expect(peak).toBe(8);
    expect(fulfilled(results)).toEqual([1, 2, 3, 5, 6, 7]);
    expect(rejected(results)).toHaveLength(2);
  });
});

describe.skipIf(!dbAvailable)("database clones", () => {
  let a: TestDatabase;
  let b: TestDatabase;
  beforeAll(async () => {
    a = await createTestDatabase();
    b = await createTestDatabase();
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });

  it("each clone is migrated and isolated from the other", async () => {
    const q = "select count(*)::int as n from information_schema.tables where table_name = 'tasks'";
    expect((await a.owner.pool.query(q)).rows[0].n).toBe(1);
    await a.owner.pool.query("insert into organization (id, name, slug) values ('o1','O','o1')");
    const count = (db: TestDatabase) =>
      db.owner.pool.query("select count(*)::int as n from organization").then((r) => r.rows[0].n);
    expect(await count(a)).toBe(1);
    expect(await count(b)).toBe(0);
  });
});
