import { loadRootEnv } from "../src/lib/root-env";
import { main } from "../evals/runner/cli";

/** `pnpm evals --suite nl|summary|injection --split dev|heldout --provider claude-cli|replay|fake` */
loadRootEnv();
main(process.argv.slice(2)).then((code) => process.exit(code));
