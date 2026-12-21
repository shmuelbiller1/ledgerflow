-- #1335 B3: database guard for explicit AI-credit grants stored on public."platformGrants".
-- The grant row JSONB `data.aiCredits` is an optional positive whole number chosen by an admin at
-- grant time (no price/cost policy is encoded here). The table itself already exists, is server-only,
-- has RLS enabled with the two-step-login policy, and is refused for browser writes; this migration
-- only adds a defensive check so malformed values cannot be stored through any writer.
-- Safe to run twice.

alter table public."platformGrants" drop constraint if exists platform_grants_ai_credits_positive;
alter table public."platformGrants" add constraint platform_grants_ai_credits_positive
  check (
    not (data ? 'aiCredits')
    or (
      jsonb_typeof(data->'aiCredits') = 'number'
      and (data->>'aiCredits') ~ '^[0-9]+$'
      and (data->>'aiCredits')::bigint between 1 and 10000000
    )
  );
