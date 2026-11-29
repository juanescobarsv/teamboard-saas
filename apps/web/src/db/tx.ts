import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "./client";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Minimal tenant context; derived from the session on the server, never from client input. */
export type OrgContext = { organizationId: string };

const storage = new AsyncLocalStorage<Tx>();

/** The transaction of the surrounding `withOrgTx` / `withSystemTx`; throws outside one. */
export function currentTx(): Tx {
  const tx = storage.getStore();
  if (!tx) throw new Error("currentTx() called outside withOrgTx or withSystemTx");
  return tx;
}

export type TxRunner = {
  withOrgTx<T>(ctx: OrgContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  withSystemTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
};

/** Binds the transaction helpers to a database; tests pass a one-connection pool. */
export function createTxRunner(getHandle: () => Db): TxRunner {
  return {
    withOrgTx: (ctx, fn) =>
      getHandle().transaction(async (tx) => {
        if (!ctx.organizationId) throw new Error("withOrgTx requires an organizationId");
        // is_local = true: transaction-scoped, as PgBouncer transaction pooling requires.
        await tx.execute(sql`select set_config('app.org_id', ${ctx.organizationId}, true)`);
        return storage.run(tx, () => fn(tx));
      }),
    withSystemTx: (fn) => getHandle().transaction((tx) => storage.run(tx, () => fn(tx))),
  };
}

const runner = createTxRunner(getDb);
export const withOrgTx = runner.withOrgTx;
export const withSystemTx = runner.withSystemTx;
