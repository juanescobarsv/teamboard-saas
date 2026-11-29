-- Explicit grants for the app role. RLS is ENABLE (not FORCE): the owner migrates and seeds.
-- No privilege on the drizzle migrations schema, and no TRUNCATE anywhere.
GRANT USAGE ON SCHEMA public TO teamboard_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_org() TO teamboard_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "user", "session", "account", "verification", "organization", "member", "invitation", "rate_limit",
  boards, board_columns, tasks, email_outbox, billing_customers, subscriptions, usage_counters,
  webhook_events, ai_calls,
  jobs, llm_daily_usage, rate_limits, fake_billing_objects
TO teamboard_app;
--> statement-breakpoint
-- Append-only logs: INSERT and SELECT only, even with the right tenant context.
GRANT SELECT, INSERT ON board_events, audit_events TO teamboard_app;
--> statement-breakpoint
-- Webhooks carry only a provider customer ID and no session. This is the one lookup that runs
-- without a tenant context; it returns an organization ID and nothing else.
CREATE OR REPLACE FUNCTION app_resolve_billing_org(p_provider text, p_customer_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT organization_id FROM public.billing_customers
    WHERE provider = p_provider AND customer_id = p_customer_id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_resolve_billing_org(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_resolve_billing_org(text, text) TO teamboard_app;
