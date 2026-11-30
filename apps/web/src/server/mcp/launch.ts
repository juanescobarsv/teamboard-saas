import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Db } from "@/db/client";
import { findMembership } from "@/server/auth/membership";
import { isMintedOrgContext, type OrgContext } from "@/server/auth/org-context";
import { systemOrgContext } from "@/server/kit/system-context";

/**
 * Org binding for the stdio server (`claude --mcp-config`, local use). A launch token is minted
 * from a session-derived `OrgContext` and signed with the app secret; the stdio process verifies
 * the signature and expiry, then re-reads the membership from the database (role fresh), so a
 * removed member's token stops working. The organization is never a tool argument.
 */
const Payload = z.object({ o: z.string().min(1), u: z.string().min(1), exp: z.number().int() });
const PREFIX = "tbmcp1";
export const LAUNCH_TOKEN_ENV = "TEAMBOARD_MCP_LAUNCH_TOKEN";
export const DEFAULT_TTL_SECONDS = 3600;

const sign = (secret: string, body: string) =>
  createHmac("sha256", secret).update(`${PREFIX}.${body}`).digest("base64url");

export function mintLaunchToken(
  ctx: OrgContext,
  secret: string,
  opts: { ttlSeconds?: number; now?: Date } = {},
): string {
  if (!isMintedOrgContext(ctx)) throw new Error("launch token needs a minted OrgContext");
  const now = opts.now ?? new Date();
  const exp = Math.floor(now.getTime() / 1000) + (opts.ttlSeconds ?? DEFAULT_TTL_SECONDS);
  const body = Buffer.from(JSON.stringify({ o: ctx.organizationId, u: ctx.userId, exp })).toString(
    "base64url",
  );
  return `${PREFIX}.${body}.${sign(secret, body)}`;
}

/** The `--mcp-config` JSON for a stdio launch of `scripts/mcp-stdio.ts`. */
export function mcpConfigFor(token: string, command = "pnpm", webDir?: string): string {
  return JSON.stringify({
    mcpServers: {
      teamboard: {
        command,
        // `webDir` lets a launcher whose cwd is outside the workspace (the claude CLI runs in tmp) find it.
        args: [
          ...(webDir ? ["--dir", webDir] : ["--filter", "@teamboard/web"]),
          "exec",
          "tsx",
          "scripts/mcp-stdio.ts",
        ],
        env: { [LAUNCH_TOKEN_ENV]: token },
      },
    },
  });
}

export async function bindFromLaunchToken(
  token: string | undefined,
  deps: { db: Db; secret: string; now?: Date },
): Promise<OrgContext> {
  const parts = (token ?? "").split(".");
  const [prefix, body, mac] = parts;
  if (parts.length !== 3 || prefix !== PREFIX || !body || !mac)
    throw new Error("invalid launch token");
  const expected = Buffer.from(sign(deps.secret, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new Error("invalid launch token");
  }
  const parsed = Payload.safeParse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  if (!parsed.success) throw new Error("invalid launch token");
  const { o, u, exp } = parsed.data;
  if (exp * 1000 <= (deps.now ?? new Date()).getTime()) throw new Error("launch token expired");
  const membership = await findMembership(deps.db, u, o);
  if (!membership) throw new Error("launch token user is not a member of the organization");
  return systemOrgContext(o, { userId: u, role: membership.role });
}
