import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { loadRootEnv } from "../src/lib/root-env";
import { createClaudeCliProvider } from "../src/server/ai/claude-cli";
import { assertNotCi, RecordInputSchema, recordAll } from "../src/server/ai/record";

/**
 * `pnpm evals:record [--inputs <file>] [--out <dir>]`: runs each input through the local
 * `claude` CLI and commits-ready recordings under fixtures/llm/replay/ (plus the regenerated
 * index module). Inputs file: a JSON array of `{ feature, model, system, user, maxOutputTokens? }`.
 */
async function main() {
  assertNotCi();
  loadRootEnv();
  const args = process.argv.slice(2);
  const flag = (name: string, def: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1]! : def;
  };
  const inputsPath = resolve(flag("--inputs", "fixtures/llm/inputs.json"));
  const dir = resolve(flag("--out", "fixtures/llm/replay"));
  const inputs = z.array(RecordInputSchema).parse(JSON.parse(await readFile(inputsPath, "utf8")));
  const recs = await recordAll({
    inputs,
    dir,
    provider: createClaudeCliProvider(),
    log: (l) => console.log(l),
  });
  console.log(`wrote ${recs.length} recording(s) to ${dir}`);
}

if (process.argv[1]?.endsWith("record-llm.ts")) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
