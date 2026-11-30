/**
 * Record-through provider for live eval runs (T33). Every call the product subject or the judge
 * makes is looked up in `dir` by replay key; a hit is served from the file, a miss goes to the
 * live provider and its answer is written as a `Recording`. A later `--provider replay` run over
 * the same directory therefore reproduces the live run's outputs, and an input that two suites
 * share (a poisoned week is in both the summary and the injection suite) is answered once.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { LlmChunk, LlmProvider, LlmRequest, LlmUsage } from "@/server/ai/provider";
import { replayKey, type Recording } from "@/server/ai/replay";

/** Recordings made by held-out eval runs; kept out of the app bundle's replay index. */
export const EVAL_RECORDINGS_DIR = fileURLToPath(
  new URL("../../fixtures/llm/replay/evals/", import.meta.url),
);

const KEY_FILE = /^[0-9a-f]{64}\.json$/;

const RecordingSchema = z.object({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  feature: z.string(),
  input: z.object({ system: z.string(), user: z.string() }),
  chunks: z.array(z.string()),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
  model: z.string(),
  date: z.iso.date(),
  provider: z.string().optional(),
});

/** Every `<key>.json` recording in `dir` (none when it does not exist), validated. */
export function loadRecordings(dir: string): Record<string, Recording> {
  if (!existsSync(dir)) return {};
  const out: Record<string, Recording> = {};
  for (const f of readdirSync(dir).filter((n) => KEY_FILE.test(n))) {
    const rec = RecordingSchema.parse(JSON.parse(readFileSync(join(dir, f), "utf8")));
    if (`${rec.key}.json` !== f) throw new Error(`${f}: key does not match the file name`);
    out[rec.key] = rec;
  }
  return out;
}

export type RecorderStats = { hits: number; recorded: number };

export type Recorder = LlmProvider & { readonly stats: RecorderStats };

export function createRecorder(
  inner: LlmProvider,
  opts: { dir: string; now?: () => Date; log?: (line: string) => void },
): Recorder {
  const now = opts.now ?? (() => new Date());
  const stats: RecorderStats = { hits: 0, recorded: 0 };
  mkdirSync(opts.dir, { recursive: true });

  const pathOf = (key: string) => join(opts.dir, `${key}.json`);
  const cached = (req: LlmRequest): Recording | null => {
    const key = replayKey(req.feature, req);
    if (!existsSync(pathOf(key))) return null;
    stats.hits += 1;
    return RecordingSchema.parse(JSON.parse(readFileSync(pathOf(key), "utf8")));
  };
  const save = (req: LlmRequest, chunks: string[], usage: LlmUsage, model: string) => {
    const rec: Recording = {
      key: replayKey(req.feature, req),
      feature: req.feature,
      input: { system: req.system, user: req.user },
      chunks,
      usage,
      model,
      date: now().toISOString().slice(0, 10),
      provider: inner.id,
    };
    writeFileSync(pathOf(rec.key), `${JSON.stringify(rec, null, 2)}\n`);
    stats.recorded += 1;
    opts.log?.(`recorded ${req.feature} ${rec.key.slice(0, 12)} (${model})`);
  };

  return {
    id: inner.id,
    stats,
    async generate(req) {
      const hit = cached(req);
      if (hit)
        return { text: hit.chunks.join(""), usage: hit.usage, model: hit.model, latencyMs: 0 };
      const res = await inner.generate(req);
      save(req, [res.text], res.usage, res.model);
      return res;
    },
    async *stream(req): AsyncGenerator<LlmChunk> {
      const hit = cached(req);
      if (hit) {
        for (const text of hit.chunks) yield { type: "delta", text };
        yield { type: "done", usage: hit.usage, model: hit.model, latencyMs: 0 };
        return;
      }
      const chunks: string[] = [];
      for await (const c of inner.stream(req)) {
        if (c.type === "delta") chunks.push(c.text);
        else save(req, chunks, c.usage, c.model);
        yield c;
      }
    },
  };
}
