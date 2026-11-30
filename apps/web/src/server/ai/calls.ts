import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AiProviderId } from "@teamboard/shared/ai";
import type { OrgTx } from "@/db/tx";
import { aiCalls } from "@/db/schema/tenant";
import type { LlmUsage } from "./provider";

/**
 * API-equivalent list prices in USD per million tokens, used only for cost estimates (actual
 * spend is $0: replay and subscription CLI). Verified on 2026-11-30 against the Claude API
 * pricing page for the models the CLI's `haiku` and `sonnet` aliases resolved to in the T33 eval
 * run: Claude Haiku 5.5 (prompts up to 100,000 tokens) and Claude Sonnet 5.5. Every input token,
 * cache reads and writes included, is priced at the base input rate (an approximation).
 */
export const PRICE_TABLE = {
  asOf: "2026-11-30",
  verified: true,
  source: "https://platform.claude.com/docs/en/about-claude/pricing",
  models: { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5" },
  usdPerMTok: {
    haiku: { input: 0.1, output: 0.5 },
    sonnet: { input: 2, output: 10 },
  },
} as const;

type PricedModel = keyof typeof PRICE_TABLE.usdPerMTok;

/** Maps a model tier or a concrete model name to a price row; undefined when not recognised. */
function priceFor(
  model: string | null | undefined,
): (typeof PRICE_TABLE.usdPerMTok)[PricedModel] | undefined {
  const m = (model ?? "").toLowerCase();
  if (m.includes("haiku")) return PRICE_TABLE.usdPerMTok.haiku;
  if (m.includes("sonnet")) return PRICE_TABLE.usdPerMTok.sonnet;
  return undefined;
}

/** Estimated cost as a 6-decimal string (matches `numeric(10,6)`); "0.000000" for unknown models. */
export function estimateCostUsd(
  model: string | null | undefined,
  usage: LlmUsage | undefined,
): string {
  const price = priceFor(model);
  if (!price || !usage) return "0.000000";
  const micro = usage.inputTokens * price.input + usage.outputTokens * price.output; // USD * 1e6 / 1e6 tokens
  return (micro / 1_000_000).toFixed(6);
}

export const AI_CALL_STATUSES = [
  "ok",
  "replay_miss",
  "unavailable",
  "invalid_output",
  "error",
] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

export type AiCallRecord = {
  feature: string;
  provider: AiProviderId;
  /** Model tier requested or concrete model that answered. */
  model?: string | null;
  usage?: LlmUsage;
  latencyMs?: number | null;
  status: AiCallStatus;
  userId?: string | null;
  requestId?: string | null;
};

/**
 * Writes one `ai_calls` row for a request, in the caller's transaction (organization from
 * `app_org()`, never from the argument). Stores counts and timings only; never prompt text.
 * Returns the row id.
 */
export async function recordAiCall(tx: OrgTx, rec: AiCallRecord): Promise<string> {
  const id = randomUUID();
  await tx.insert(aiCalls).values({
    id,
    organizationId: sql`app_org()`,
    userId: rec.userId ?? null,
    feature: rec.feature,
    provider: rec.provider,
    model: rec.model ?? null,
    inputTokens: rec.usage?.inputTokens ?? null,
    outputTokens: rec.usage?.outputTokens ?? null,
    latencyMs:
      rec.latencyMs === undefined || rec.latencyMs === null ? null : Math.round(rec.latencyMs),
    costEstimateUsd: estimateCostUsd(rec.model, rec.usage),
    status: rec.status,
    requestId: rec.requestId ?? null,
  });
  return id;
}
