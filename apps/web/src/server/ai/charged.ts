import { withOrgTx, type OrgTx } from "@/db/tx";
import type { OrgContext } from "@/server/auth/org-context";
import { authorizeAiCall, refundAiCall } from "./budget";
import type { LlmProvider } from "./provider";

/**
 * One AI request around a slow model call (ADR-052). `prepare` (limits, input) and the charge share
 * a short transaction; `call` runs after it has committed, so it holds no row lock and no pooled
 * connection; when `call` throws, a second short transaction gives the monthly action back and the
 * error goes on. A refusal by the quota or the daily guard rolls `prepare` back too.
 *
 * A process that dies during `call` leaves the action charged.
 */
export async function runCharged<P, T>(
  ctx: OrgContext,
  provider: LlmProvider,
  prepare: (tx: OrgTx) => Promise<P>,
  call: (prepared: P) => Promise<T>,
): Promise<T> {
  const { prepared, authorization } = await withOrgTx(ctx, async (tx) => ({
    prepared: await prepare(tx),
    authorization: await authorizeAiCall(tx, { provider }),
  }));
  try {
    return await call(prepared);
  } catch (err) {
    // A refund that fails must not hide why the call failed.
    await withOrgTx(ctx, (tx) => refundAiCall(tx, authorization)).catch(() => undefined);
    throw err;
  }
}
