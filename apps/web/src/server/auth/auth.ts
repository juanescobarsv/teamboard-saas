import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { getDb, type Db } from "@/db/client";
import * as schema from "@/db/schema/auth";
import { getEnv } from "@/lib/env";
import { ac, roles } from "./access-control";
import { DEMO_SIGN_IN_PATH, demoSignIn } from "./demo-plugin";
import { txBoundDb } from "./tx-adapter";

export const INVITATION_EXPIRES_IN_SECONDS = 48 * 60 * 60;

export type AuthOptions = {
  /** Sign-in attempts per 60 s window per client (env `AUTH_RATE_LIMIT_SIGN_IN_MAX`). */
  signInMax?: number;
  /** Sign-up attempts per 60 s window per client (ADR-022). */
  signUpMax?: number;
  baseURL?: string;
  /** Registers the one-click demo sign-in endpoint (env `DEMO_MODE`). Off by default. */
  demoMode?: boolean;
};

/**
 * Better Auth: email and password (verification off), organizations plugin with the four roles
 * built from the shared matrix, database-backed rate limiting. Pass a transaction-bound handle
 * (`txBoundDb`) so `auth.api.*` calls join the surrounding transaction.
 */
export function createAuth(db: Db, secret: string, opts: AuthOptions = {}) {
  return betterAuth({
    secret,
    baseURL: opts.baseURL,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: opts.signInMax ?? 5 },
        // ADR-022: sign-up gets its own rule next to sign-in.
        "/sign-up/email": { window: 60, max: opts.signUpMax ?? 5 },
        ...(opts.demoMode
          ? { [DEMO_SIGN_IN_PATH]: { window: 60, max: opts.signInMax ?? 5 } }
          : {}),
      },
    },
    plugins: [
      organization({ ac, roles, invitationExpiresIn: INVITATION_EXPIRES_IN_SECONDS }),
      ...(opts.demoMode ? [demoSignIn()] : []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | undefined;

/** Lazy singleton on the runtime (app-role) handle, wrapped so it follows the active transaction. */
export function getAuth(): Auth {
  if (!instance) {
    const env = getEnv();
    instance = createAuth(txBoundDb(getDb()), env.BETTER_AUTH_SECRET, {
      signInMax: env.AUTH_RATE_LIMIT_SIGN_IN_MAX,
      signUpMax: env.AUTH_RATE_LIMIT_SIGN_IN_MAX,
      demoMode: env.DEMO_MODE,
      baseURL:
        env.BETTER_AUTH_URL ??
        (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined),
    });
  }
  return instance;
}

export function resetAuthForTests(): void {
  instance = undefined;
}
