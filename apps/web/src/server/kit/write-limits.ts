import { createHmac } from "node:crypto";
import type { Db } from "@/db/client";
import { getEnv, type Env } from "@/lib/env";
import { clientNetwork } from "./client-network";
import { rateLimit } from "./rate-limit";

const WINDOW_SECONDS = 10 * 60;

const MAX = {
  org: (e: Env) => e.ORG_CREATE_RATE_LIMIT_MAX,
  board: (e: Env) => e.BOARD_CREATE_RATE_LIMIT_MAX,
  task: (e: Env) => e.TASK_CREATE_RATE_LIMIT_MAX,
  edit: (e: Env) => e.TASK_EDIT_RATE_LIMIT_MAX,
  ai: (e: Env) => e.AI_RATE_LIMIT_MAX,
} as const;

/**
 * The caller's network as a keyed hash, which cannot be matched to an address without the secret;
 * null outside a request.
 */
async function addressKey(request: Request | undefined, secret: string): Promise<string | null> {
  let headers = request?.headers;
  if (!headers) {
    try {
      headers = await (await import("next/headers")).headers();
    } catch {
      return null;
    }
  }
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!ip) return null;
  return createHmac("sha256", secret)
    .update(`rate-limit:${clientNetwork(ip)}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Limits how often one caller creates rows, edits tasks or runs AI (10-minute window). Callers are users; on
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
  const address = env.DEMO_MODE ? await addressKey(meta.request, env.BETTER_AUTH_SECRET) : null;
  const caller = address ? `ip:${address}` : `user:${ctx.userId}`;
  await rateLimit(`write:${kind}:${caller}`, MAX[kind](env), WINDOW_SECONDS, tx);
}
