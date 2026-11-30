import { describe, expect, it, vi } from "vitest";
import { DailyGuardExhausted } from "@/server/ai/budget";
import { createFakeProvider } from "@/server/ai/fake";
import { collect, type LlmProvider, type LlmRequest } from "@/server/ai/provider";
import { evalDailyLimit, withEvalGuard } from "./guard";

const req: LlmRequest = {
  feature: "f",
  model: "haiku",
  system: "s",
  user: "u",
  maxOutputTokens: 10,
};
const live = (): LlmProvider => ({
  ...createFakeProvider(() => ({ text: "hi" })),
  id: "claude-cli",
});

describe("eval daily guard", () => {
  it("consumes one eval unit before every live call, generate and stream", async () => {
    const consume = vi.fn(async () => 1);
    const p = withEvalGuard(live(), consume);
    await p.generate(req);
    expect((await collect(p.stream(req))).text).toBe("hi");
    expect(consume).toHaveBeenCalledTimes(2);
  });

  it("stops the call when the eval bucket is used up", async () => {
    const inner = live();
    const spy = vi.spyOn(inner, "generate");
    const p = withEvalGuard(inner, async () => {
      throw new DailyGuardExhausted("eval", 600);
    });
    await expect(p.generate(req)).rejects.toBeInstanceOf(DailyGuardExhausted);
    expect(spy).not.toHaveBeenCalled();
  });

  it("leaves replay and fake untouched", () => {
    const fake = createFakeProvider();
    expect(withEvalGuard(fake, async () => 0)).toBe(fake);
  });

  it("reads EVAL_DAILY_LLM_CALL_LIMIT with the default as fallback", () => {
    expect(evalDailyLimit({ EVAL_DAILY_LLM_CALL_LIMIT: "25" })).toBe(25);
    expect(evalDailyLimit({ EVAL_DAILY_LLM_CALL_LIMIT: "x" })).toBe(600);
  });
});
