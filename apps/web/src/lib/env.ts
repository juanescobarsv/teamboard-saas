import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");
const int = (def: number) => z.coerce.number().int().positive().default(def);
const blank = (v: unknown) => (v === "" ? undefined : v);
const opt = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.optional());

const schema = z
  .object({
    DATABASE_URL: opt(z.string().min(1)),
    DATABASE_URL_APP: z.string().min(1),
    DATABASE_URL_TEST: opt(z.string().min(1)),
    BETTER_AUTH_SECRET: z.string().min(16),
    BETTER_AUTH_URL: opt(z.url()),
    AUTH_RATE_LIMIT_SIGN_IN_MAX: z.preprocess(blank, int(5)),
    INVITE_RATE_LIMIT_MAX: z.preprocess(blank, int(10)),
    ORG_CREATE_RATE_LIMIT_MAX: z.preprocess(blank, int(5)),
    BOARD_CREATE_RATE_LIMIT_MAX: z.preprocess(blank, int(10)),
    TASK_CREATE_RATE_LIMIT_MAX: z.preprocess(blank, int(60)),
    TASK_EDIT_RATE_LIMIT_MAX: z.preprocess(blank, int(300)),
    AI_RATE_LIMIT_MAX: z.preprocess(blank, int(20)),
    BILLING_PROVIDER: z.preprocess(blank, z.enum(["fake", "stripe"]).default("fake")),
    BILLING_FAKE_WEBHOOK_SECRET: opt(z.string().min(16)),
    STRIPE_SECRET_KEY: opt(z.string().min(1)),
    STRIPE_WEBHOOK_SECRET: opt(z.string().min(1)),
    STRIPE_PRICE_PRO: opt(z.string().min(1)),
    AI_PROVIDER: z.preprocess(blank, z.enum(["replay", "claude-cli", "fake"]).default("replay")),
    CLAUDE_CLI_PATH: z.preprocess(blank, z.string().default("claude")),
    DAILY_LLM_CALL_LIMIT: z.preprocess(blank, int(200)),
    EVAL_DAILY_LLM_CALL_LIMIT: z.preprocess(blank, int(600)),
    REALTIME_TRANSPORT: z.preprocess(blank, z.enum(["pg-tail"]).default("pg-tail")),
    REALTIME_POLL_MS: z.preprocess(blank, int(500)),
    REALTIME_STREAM_MAX_MS: z.preprocess(blank, int(25_000)),
    DEMO_MODE: z.preprocess(blank, bool.default(false)),
    SEED_REFERENCE_DATE: opt(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    SEED_ALLOW_REMOTE: z.preprocess(blank, bool.default(false)),
  })
  .superRefine((env, ctx) => {
    const need = (key: string, ok: boolean) =>
      ok || ctx.addIssue({ code: "custom", path: [key], message: `${key} is required here` });
    if (env.BILLING_PROVIDER === "fake") {
      need("BILLING_FAKE_WEBHOOK_SECRET", env.BILLING_FAKE_WEBHOOK_SECRET !== undefined);
    } else {
      need("STRIPE_SECRET_KEY", env.STRIPE_SECRET_KEY !== undefined);
      need("STRIPE_WEBHOOK_SECRET", env.STRIPE_WEBHOOK_SECRET !== undefined);
      need("STRIPE_PRICE_PRO", env.STRIPE_PRICE_PRO !== undefined);
      // Test mode only (CLAUDE.md, ADR-016): a live key must never reach the provider.
      const key = env.STRIPE_SECRET_KEY;
      if (key !== undefined && !/^(sk|rk)_test_/.test(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["STRIPE_SECRET_KEY"],
          message:
            "STRIPE_SECRET_KEY must be a test-mode key (sk_test_ or rk_test_); live keys are refused",
        });
      }
    }
  });

export type Env = z.infer<typeof schema>;

/** Parses a source (default `process.env`) without caching; throws a ZodError naming bad keys. */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  return schema.parse(source);
}

let cached: Env | undefined;

/**
 * Validated environment, parsed on first call so `next build` and scripts that need no secrets
 * never trip over missing variables. Server only; none of these is `NEXT_PUBLIC`.
 */
export function getEnv(): Env {
  cached ??= parseEnv();
  return cached;
}

export function resetEnvCache(): void {
  cached = undefined;
}

/** Just the runtime database URL, so the DB layer does not demand unrelated secrets. */
export function getAppDatabaseUrl(): string {
  return z.string().min(1, "DATABASE_URL_APP is required").parse(process.env.DATABASE_URL_APP);
}
