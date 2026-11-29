import { randomBytes } from "node:crypto";

export type FillOptions = {
  /** Source of random bytes; injectable for tests. */
  random?: (size: number) => Buffer;
  /** Host port of the local Compose Postgres. */
  pgPort?: string;
};

export type FillResult = { content: string; filled: string[] };

const LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const isBlank = (raw: string) =>
  raw
    .replace(/\s+#.*$/, "")
    .trim()
    .replace(/^(['"])\1$/, "") === "";

/** Value of `key` in dotenv `content`, or undefined when absent. */
export function readEnvValue(content: string, key: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m?.[1] === key) return m[2]!.trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return undefined;
}

/**
 * Fills blank local settings in dotenv `content`: `BETTER_AUTH_SECRET`,
 * `BILLING_FAKE_WEBHOOK_SECRET`, a local `DATABASE_URL` (Compose defaults) and `DATABASE_URL_APP`
 * (role `teamboard_app`, random password, same host and database as `DATABASE_URL`). A key that
 * already has a non-blank value is never touched. Returns the new content and the keys filled.
 */
export function fillEnv(content: string, opts: FillOptions = {}): FillResult {
  const random = opts.random ?? ((n: number) => randomBytes(n));
  const lines = content.split("\n");
  const filled: string[] = [];
  const fill = (key: string, value: () => string) => {
    let i = lines.findIndex((l) => LINE.exec(l)?.[1] === key);
    if (i === -1) i = lines.push(`${key}=`) - 1;
    if (!isBlank(LINE.exec(lines[i]!)![2]!)) return;
    lines[i] = `${key}=${value()}`;
    filled.push(key);
  };

  const port = opts.pgPort ?? readEnvValue(content, "PG_PORT") ?? "5432";
  const secret = () => random(32).toString("base64url");

  fill("BETTER_AUTH_SECRET", secret);
  fill("BILLING_FAKE_WEBHOOK_SECRET", secret);
  fill(
    "DATABASE_URL",
    () => `postgres://teamboard:teamboard@localhost:${port || "5432"}/teamboard`,
  );
  fill("DATABASE_URL_APP", () => {
    const owner = new URL(readEnvValue(lines.join("\n"), "DATABASE_URL")!);
    const app = new URL(owner.toString());
    app.username = "teamboard_app";
    app.password = random(18).toString("hex");
    return app.toString();
  });

  return { content: lines.join("\n"), filled };
}
