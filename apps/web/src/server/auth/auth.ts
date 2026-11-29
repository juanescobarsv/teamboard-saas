import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import type { Db } from "@/db/client";
import * as schema from "@/db/schema/auth";

/**
 * Minimal Better Auth configuration (T02): enough to pin the table shapes in `db/schema/auth.ts`
 * (core tables plus the organization plugin and database-backed rate limiting). T03 extends this
 * with the permission matrix, hooks, demo sign-in and the lazily built singleton.
 */
export function createAuth(db: Db, secret: string) {
  return betterAuth({
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: true },
    rateLimit: { storage: "database" },
    plugins: [organization()],
  });
}
