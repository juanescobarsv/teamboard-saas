import { main } from "../evals/check";

/** `pnpm evals:check`: exits non-zero when a committed held-out score misses its target. */
process.exit(main());
