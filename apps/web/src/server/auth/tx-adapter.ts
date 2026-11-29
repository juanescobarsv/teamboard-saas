import type { Db } from "@/db/client";
import { tryCurrentTx } from "@/db/tx";

/**
 * ADR-014: a Drizzle handle for Better Auth's adapter that resolves, on every property access, to
 * the AsyncLocalStorage-bound transaction when one is active (inside `withOrgTx` / `withSystemTx`)
 * and to the base handle otherwise. `auth.api.*` calls made inside our transaction therefore
 * commit or roll back together with our own writes.
 */
export function txBoundDb(base: Db): Db {
  return new Proxy(base, {
    get(_target, prop) {
      const target = (tryCurrentTx() ?? base) as unknown as Record<string | symbol, unknown>;
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
