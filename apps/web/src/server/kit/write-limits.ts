import { createHash } from "node:crypto";
import type { Db } from "@/db/client";
import { getEnv, type Env } from "@/lib/env";
import { rateLimit } from "./rate-limit";

const WINDOW_SECONDS = 10 * 60;

const MAX = {
  org: (e: Env) => e.ORG_CREATE_RATE_LIMIT_MAX,
  board: (e: Env) => e.BOARD_CREATE_RATE_LIMIT_MAX,
  task: (e: Env) => e.TASK_CREATE_RATE_LIMIT_MAX,
  ai: (e: Env) => e.AI_RATE_LIMIT_MAX,
} as const;

/** The caller's address, hashed so `rate_limits` holds no personal data; null outside a request. */
async function addressKey(request: Request | undefined): Promise<string | null> {
  let headers = request?.headers;
  if (!headers) {
    try {
      headers = await (await import("next/headers")).headers();
    } catch {
      return null;
    }
  }
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 32) : null;
}

/**
 * Limits how often one caller creates rows or runs AI (10-minute window). Callers are users; on
 * the public demo every visitor shares the seeded users, so there the caller is the address.
 * Counted on the handler's transaction, for the reason given in `members.invite`.
 */
export async function limitWrites(
  kind: keyof typeof MAX,
  ctx: { userId: string },
  meta: { request?: Request },
  tx: Db,
): Promise<void> {
  const env = getEnv();
  const address = env.DEMO_MODE ? await addressKey(meta.request) : null;
  const caller = address ? `ip:${address}` : `user:${ctx.userId}`;
  await rateLimit(`write:${kind}:${caller}`, MAX[kind](env), WINDOW_SECONDS, tx);
}
