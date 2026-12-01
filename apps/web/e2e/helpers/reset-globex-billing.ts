import { Pool } from "pg";
import { GLOBEX_AI_USED } from "../../src/db/seed/billing";
import { SEED_BOARDS, SEED_ORGS } from "../../src/lib/seed-manifest";
import { E2E_REFERENCE_DATE, e2eDatabaseUrls } from "../env";

const ORG = SEED_ORGS.globex.id;
const CUSTOMER = "cus_seed_globex";
const REFERENCE = new Date(`${E2E_REFERENCE_DATE}T12:00:00Z`);

/**
 * Puts the seeded Globex organization back into its seeded billing state: Free plan, its seeded
 * boards only, the seeded AI usage (in the current UTC month: the app reads the usage period from the
 * database clock, not from the pinned seed date), and no webhook events or fake-provider objects from a
 * previous upgrade. The billing flow starts from that state and ends on Pro with a third board,
 * so without this it could run only once per database (`--repeat-each` on one database failed
 * on the second repeat). Uses the owner role of the dedicated e2e database; audit rows are left
 * (the flow asserts nothing about them), and nothing outside Globex is touched.
 *
 * Specs that mutate Globex must not run concurrently with each other: run repeats with one worker.
 */
export async function resetGlobexBilling(): Promise<void> {
  const pool = new Pool({ connectionString: e2eDatabaseUrls().owner, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from webhook_events where organization_id = $1", [ORG]);
    await client.query("delete from jobs where organization_id = $1", [ORG]);
    // The fake provider's remote objects of this customer (subscription, checkout sessions, events).
    await client.query("delete from fake_billing_objects where id <> $1 and data::text like $2", [
      CUSTOMER,
      // `_` is a LIKE wildcard: escape it so only this customer's objects match.
      `%${CUSTOMER.replace(/[\\%_]/g, "\\$&")}%`,
    ]);
    const keep = SEED_BOARDS.filter((b) => b.org === "globex").map((b) => b.id);
    await client.query("delete from boards where organization_id = $1 and id <> all($2::text[])", [
      ORG,
      keep,
    ]);
    await client.query("delete from ai_calls where organization_id = $1 and created_at > $2", [
      ORG,
      REFERENCE.toISOString(),
    ]);
    await client.query(
      `update subscriptions set provider = 'fake', subscription_id = null, status = 'active',
         plan = $2, cancel_at_period_end = false, current_period_end = null, last_event_id = null,
         updated_at = $3
       where organization_id = $1`,
      [ORG, SEED_ORGS.globex.plan, new Date(REFERENCE.getTime() - 9 * 86_400_000).toISOString()],
    );
    await client.query(
      `insert into billing_customers (organization_id, provider, customer_id) values ($1, 'fake', $2)
       on conflict (organization_id) do update set customer_id = excluded.customer_id`,
      [ORG, CUSTOMER],
    );
    await client.query("delete from usage_counters where organization_id = $1", [ORG]);
    await client.query(
      `insert into usage_counters (organization_id, metric, period_start, count)
       values ($1, 'ai_actions', date_trunc('month', now() at time zone 'utc')::date, $2)`,
      [ORG, GLOBEX_AI_USED],
    );
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}
