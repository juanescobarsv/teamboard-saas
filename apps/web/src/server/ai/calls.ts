import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AiProviderId } from "@teamboard/shared/ai";
import type { OrgTx } from "@/db/tx";
import { aiCalls } from "@/db/schema/tenant";
import type { LlmUsage } from "./provider";

/**
 * API-equivalent list prices in USD per million tokens, used only for cost estimates (actual
 * spend is $0: replay and subscription CLI). UNVERIFIED: written from memory of the public
 * Anthropic pricing on 2026-11-29 without opening the pricing page. Re-check and flip
 * `verified` before quoting these anywhere.
 */
export const PRICE_TABLE = {
  asOf: "2026-11-29",
  verified: false,
  source: "https://www.anthropic.com/pricing",
  usdPerMTok: {
    haiku: { input: 1, output: 5 },
    sonnet: { input: 3, output: 15 },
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
