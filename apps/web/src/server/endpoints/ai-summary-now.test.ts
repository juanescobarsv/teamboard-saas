import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { summaryNow } from "./ai-summary";

function useEnv(vars: Record<string, string>) {
  const required = {
    DATABASE_URL_APP: "postgres://app@127.0.0.1:5432/unused",
    BETTER_AUTH_SECRET: "a".repeat(32),
    BILLING_PROVIDER: "fake",
    BILLING_FAKE_WEBHOOK_SECRET: "b".repeat(32),
  };
  for (const [k, v] of Object.entries({ ...required, ...vars })) vi.stubEnv(k, v);
  resetEnvCache();
}

describe("summaryNow", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it("ends the window at the seed reference instant in replay mode", () => {
    useEnv({ AI_PROVIDER: "replay", SEED_REFERENCE_DATE: "2026-11-29" });
    expect(summaryNow().toISOString()).toBe("2026-11-29T12:00:00.000Z");
  });

  it("uses the real clock in replay mode without a reference date", () => {
    useEnv({ AI_PROVIDER: "replay", SEED_REFERENCE_DATE: "" });
    expect(Math.abs(summaryNow().getTime() - Date.now())).toBeLessThan(5_000);
  });

  it("uses the real clock for live providers even when a reference date is set", () => {
    useEnv({ AI_PROVIDER: "fake", SEED_REFERENCE_DATE: "2026-11-29" });
    expect(Math.abs(summaryNow().getTime() - Date.now())).toBeLessThan(5_000);
  });
});
