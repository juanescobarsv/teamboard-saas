import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertSeedHostAllowed, remoteAllowed } from "../guard";
import { fillEnv, readEnvValue } from "../setup-env";

describe("assertSeedHostAllowed", () => {
  const remote = ["postgres", "://u:p@ep-cool-123.", "neon.tech/db"].join("");

  it("accepts local hosts", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(() => assertSeedHostAllowed(`postgres://u:p@${host}:5462/db`, false)).not.toThrow();
    }
  });

  it("refuses a remote host unless SEED_ALLOW_REMOTE is set", () => {
    expect(() => assertSeedHostAllowed(remote, false)).toThrow(/Refusing to seed non-local host/);
    expect(() => assertSeedHostAllowed(remote, true)).not.toThrow();
  });

  it("refuses host overrides in the query string and invalid URLs", () => {
    expect(() =>
      assertSeedHostAllowed("postgres://u:p@localhost/db?host=evil.example.net", false),
    ).toThrow(/query parameter/);
    expect(() => assertSeedHostAllowed("not a url", false)).toThrow();
  });

  it("reads SEED_ALLOW_REMOTE as 1 or true only", () => {
    expect([
      remoteAllowed("1"),
      remoteAllowed("true"),
      remoteAllowed("false"),
      remoteAllowed(undefined),
    ]).toEqual([true, true, false, false]);
  });
});

describe("fillEnv", () => {
  const random = (n: number) => Buffer.alloc(n, 7);
  const example = [
    "DATABASE_URL=",
    "DATABASE_URL_APP=",
    "PG_PORT=5462",
    "BETTER_AUTH_SECRET=",
    "BILLING_FAKE_WEBHOOK_SECRET=",
    "AI_PROVIDER=replay",
    "",
  ].join("\n");

  it("fills blank secrets and derives the app URL from the owner URL", () => {
    const { content, filled } = fillEnv(example, { random });
    expect(filled).toEqual([
      "BETTER_AUTH_SECRET",
      "BILLING_FAKE_WEBHOOK_SECRET",
      "DATABASE_URL",
      "DATABASE_URL_APP",
    ]);
    expect(readEnvValue(content, "BETTER_AUTH_SECRET")!.length).toBeGreaterThanOrEqual(32);
    expect(readEnvValue(content, "BILLING_FAKE_WEBHOOK_SECRET")!.length).toBeGreaterThanOrEqual(16);
    const owner = new URL(readEnvValue(content, "DATABASE_URL")!);
    const app = new URL(readEnvValue(content, "DATABASE_URL_APP")!);
    expect([owner.hostname, owner.port, app.hostname, app.port]).toEqual([
      "localhost",
      "5462",
      "localhost",
      "5462",
    ]);
    expect(app.username).toBe("teamboard_app");
    expect(app.password.length).toBeGreaterThan(8);
    expect(readEnvValue(content, "AI_PROVIDER")).toBe("replay");
  });

  it("never overwrites existing non-blank values and is idempotent", () => {
    const keep = ["pre", "set", "-value-0123456789abcdef0123456789"].join("");
    const input = `BETTER_AUTH_SECRET=${keep}\nDATABASE_URL="postgres://o:o@localhost:1/x"\nDATABASE_URL_APP=\n`;
    const first = fillEnv(input, { random });
    expect(readEnvValue(first.content, "BETTER_AUTH_SECRET")).toBe(keep);
    expect(readEnvValue(first.content, "DATABASE_URL")).toBe("postgres://o:o@localhost:1/x");
    expect(first.filled).not.toContain("BETTER_AUTH_SECRET");
    expect(first.filled).not.toContain("DATABASE_URL");
    const second = fillEnv(first.content, { random });
    expect(second.filled).toEqual([]);
    expect(second.content).toBe(first.content);
  });

  it("works on a temp .env file and appends missing keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "tb-env-"));
    try {
      const file = join(dir, ".env");
      writeFileSync(file, "PG_PORT=5499\n");
      const { content } = fillEnv(readFileSync(file, "utf8"));
      writeFileSync(file, content);
      const written = readFileSync(file, "utf8");
      expect(readEnvValue(written, "DATABASE_URL")).toContain(":5499/");
      expect(readEnvValue(written, "BETTER_AUTH_SECRET")!.length).toBeGreaterThanOrEqual(32);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
