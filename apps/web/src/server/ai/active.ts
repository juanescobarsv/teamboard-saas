import { getLlmProvider, type LlmProvider } from "./index";

let override: LlmProvider | undefined;

/** Test hook: serve every AI endpoint from this provider (undefined restores `AI_PROVIDER`). */
export function setActiveProvider(provider: LlmProvider | undefined): void {
  override = provider;
}

/** The provider AI endpoints call: the test override, else the one selected by `AI_PROVIDER`. */
export function activeProvider(): LlmProvider {
  return override ?? getLlmProvider();
}
