import { z } from "zod";
import { assertAppRole } from "@/db/assert-app-role";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { getAuth } from "@/server/auth/auth";
import { allowlistedHandler } from "@/server/auth/http-allowlist";
import { defineRoute } from "@/server/kit/endpoint";

/** `GET /api/health`: database reachable and connected as the RLS-bound app role. */
export const health = defineRoute({
  id: "system.health",
  method: "GET",
  access: { kind: "public", auth: "none" },
  params: z.object({}),
  handler: async () => {
    try {
      await assertAppRole(getDb());
      return Response.json({ db: "ok", rls: "enforced" });
    } catch {
      // No detail in the body: keep error text out of an unauthenticated response.
      return Response.json({ db: "error", rls: "unverified" }, { status: 503 });
    }
  },
});

const authParams = z.looseObject({});
const authHandler = allowlistedHandler((req) => getAuth().handler(req), {
  demo: () => getEnv().DEMO_MODE,
});

/** Better Auth's HTTP surface, behind the allowlist (ADR-014). Authentication is its own concern. */
export const authGet = defineRoute({
  id: "system.auth.get",
  method: "GET",
  access: { kind: "public", auth: "none" },
  params: authParams,
  handler: (_ctx, _tx, _params, meta) => authHandler(meta.request!),
});

export const authPost = defineRoute({
  id: "system.auth.post",
  method: "POST",
  access: { kind: "public", auth: "none" },
  params: authParams,
  handler: (_ctx, _tx, _params, meta) => authHandler(meta.request!),
});
