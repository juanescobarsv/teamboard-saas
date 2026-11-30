import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

// Built at runtime: secret-shaped literals must not be committed.
const secret = (tag: string) => ["x", tag, "0123456789abcdef"].join("-");

const stripeKey = (mode: string, prefix = "sk") => [prefix, mode, "0123456789abcdef"].join("_");

const base = {
  DATABASE_URL_APP: "postgres://teamboard_app@localhost:5432/teamboard",
  BETTER_AUTH_SECRET: secret("auth"),
};

describe("env", () => {
  it("BILLING_PROVIDER=fake without its secret is an error naming the variable", () => {
    expect(() => parseEnv({ ...base, BILLING_PROVIDER: "fake" })).toThrow(
      /BILLING_FAKE_WEBHOOK_SECRET/,
    );
  });

  it("fake is the default provider and applies documented defaults", () => {
    const env = parseEnv({ ...base, BILLING_FAKE_WEBHOOK_SECRET: secret("hook") });
    expect(env).toMatchObject({
      BILLING_PROVIDER: "fake",
      AI_PROVIDER: "replay",
      DAILY_LLM_CALL_LIMIT: 200,
      EVAL_DAILY_LLM_CALL_LIMIT: 600,
      REALTIME_TRANSPORT: "pg-tail",
      REALTIME_POLL_MS: 500,
      REALTIME_STREAM_MAX_MS: 25_000,
      AUTH_RATE_LIMIT_SIGN_IN_MAX: 5,
      INVITE_RATE_LIMIT_MAX: 10,
      DEMO_MODE: false,
      CLAUDE_CLI_PATH: "claude",
    });
  });

  it("treats blank values as unset and parses flags", () => {
    const env = parseEnv({
      ...base,
      BILLING_FAKE_WEBHOOK_SECRET: secret("hook"),
      STRIPE_SECRET_KEY: "",
      DEMO_MODE: "true",
      REALTIME_POLL_MS: "250",
    });
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.DEMO_MODE).toBe(true);
    expect(env.REALTIME_POLL_MS).toBe(250);
  });

  it("stripe mode requires the Stripe keys, not the fake secret", () => {
    expect(() => parseEnv({ ...base, BILLING_PROVIDER: "stripe" })).toThrow(/STRIPE_SECRET_KEY/);
    expect(() =>
      parseEnv({
        ...base,
        BILLING_PROVIDER: "stripe",
        STRIPE_SECRET_KEY: stripeKey("test"),
        STRIPE_WEBHOOK_SECRET: secret("wh"),
      }),
    ).toThrow(/STRIPE_PRICE_PRO/);
    expect(() =>
      parseEnv({
        ...base,
        BILLING_PROVIDER: "stripe",
        STRIPE_SECRET_KEY: stripeKey("test"),
        STRIPE_WEBHOOK_SECRET: secret("wh"),
        STRIPE_PRICE_PRO: "price_test_pro",
      }),
    ).not.toThrow();
  });

  it("stripe mode refuses live keys and accepts test keys", () => {
    const stripe = {
      ...base,
      BILLING_PROVIDER: "stripe",
      STRIPE_WEBHOOK_SECRET: secret("wh"),
      STRIPE_PRICE_PRO: "price_test_pro",
    };
    for (const key of [stripeKey("live"), stripeKey("live", "rk"), "not-a-stripe-key"]) {
      expect(() => parseEnv({ ...stripe, STRIPE_SECRET_KEY: key })).toThrow(/test-mode key/);
    }
    for (const key of [stripeKey("test"), stripeKey("test", "rk")]) {
      expect(() => parseEnv({ ...stripe, STRIPE_SECRET_KEY: key })).not.toThrow();
    }
  });

  it("rejects a missing app database URL and a short auth secret", () => {
    expect(() => parseEnv({ BETTER_AUTH_SECRET: secret("auth") })).toThrow(/DATABASE_URL_APP/);
    expect(() => parseEnv({ ...base, BETTER_AUTH_SECRET: "short" })).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("is lazy: importing the module needs no environment", async () => {
    const mod = await import("./env");
    expect(typeof mod.getEnv).toBe("function");
  });
});
