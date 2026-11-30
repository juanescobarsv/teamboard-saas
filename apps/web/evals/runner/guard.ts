import { DEFAULT_DAILY_LIMITS } from "@/server/ai/budget";
import { isLiveProvider, type LlmProvider } from "@/server/ai/provider";

/** `EVAL_DAILY_LLM_CALL_LIMIT`, or the default eval allowance. */
export function evalDailyLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env.EVAL_DAILY_LLM_CALL_LIMIT);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_DAILY_LIMITS.eval;
}

/**
 * Live calls of an eval run count against the `eval` daily bucket: `consume` runs before every
 * call (and throws `DailyGuardExhausted` when the bucket is used up). Replay and fake pass through.
 */
export function withEvalGuard(inner: LlmProvider, consume: () => Promise<unknown>): LlmProvider {
  if (!isLiveProvider(inner.id)) return inner;
  return {
    id: inner.id,
    generate: async (req) => {
      await consume();
      return inner.generate(req);
    },
    stream: async function* (req) {
      await consume();
      yield* inner.stream(req);
    },
  };
}
