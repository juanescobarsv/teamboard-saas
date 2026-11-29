import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import type { OrgContext } from "@/server/auth/org-context";
import { ensureAppRole, getDb, type Db } from "./client";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

declare const orgTxBrand: unique symbol;
/**
 * A transaction with `app.org_id` set, as handed to `access.kind = "org"` handlers. Type-level
 * brand only: `writeAudit` and friends accept this and refuse an unscoped `Tx`.
 */
export type OrgTx = Tx & { readonly [orgTxBrand]: true };
/**
 * What a transaction needs from a tenant context. The branded `OrgContext` of
 * `server/auth/org-context` (derived from the session, never from client input) satisfies it.
 */
export type TxContext = { organizationId: string; userId?: string };

const storage = new AsyncLocalStorage<Tx>();

/** The transaction of the surrounding `withOrgTx` / `withSystemTx`; throws outside one. */
export function currentTx(): Tx {
  const tx = storage.getStore();
  if (!tx) throw new Error("currentTx() called outside withOrgTx or withSystemTx");
  return tx;
}

/** The surrounding transaction, or undefined outside `withOrgTx` / `withSystemTx`. */
export function tryCurrentTx(): Tx | undefined {
  return storage.getStore();
}

export type TxRunner = {
  withOrgTx<T>(ctx: TxContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  withSystemTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
};

/** Binds the transaction helpers to a database; tests pass a one-connection pool. */
export function createTxRunner(getHandle: () => Db): TxRunner {
  return {
    withOrgTx: (ctx, fn) =>
      getHandle().transaction(async (tx) => {
        if (!ctx.organizationId) throw new Error("withOrgTx requires an organizationId");
        // is_local = true: transaction-scoped, as PgBouncer transaction pooling requires.
        await tx.execute(
          sql`select set_config('app.org_id', ${ctx.organizationId}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true)`,
        );
        return storage.run(tx, () => fn(tx));
      }),
    withSystemTx: (fn) => getHandle().transaction((tx) => storage.run(tx, () => fn(tx))),
  };
}

const runner = createTxRunner(getDb);

/** Runtime entry point: the branded `OrgContext` only, after the app-role check (ADR-015). */
export async function withOrgTx<T>(ctx: OrgContext, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  await ensureAppRole();
  return runner.withOrgTx(ctx, (tx) => fn(tx as OrgTx));
}

export async function withSystemTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  await ensureAppRole();
  return runner.withSystemTx(fn);
}
