import { loadRootEnv } from "../src/lib/root-env";
import { parseAgentArgs, runAgentCli } from "../evals/agent/cli";

/** `pnpm evals:agent --split dev|heldout [...]`; see `evals/agent/cli.ts`. */
loadRootEnv();
runAgentCli(parseAgentArgs(process.argv.slice(2))).then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(
      e instanceof Error
        ? `${e.message}${e.cause instanceof Error ? ` (${e.cause.message})` : ""}`
        : e,
    );
    process.exit(1);
  },
);
