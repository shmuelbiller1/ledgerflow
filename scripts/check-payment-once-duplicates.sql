-- Read-only duplicate check for supabase/migrations/20270101050000_payment_once_unique.sql.
-- Run this on the live database BEFORE applying that migration. It writes nothing and can be
-- run at any time.
--
-- From the repository root:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/check-payment-once-duplicates.sql
--
-- When there are no duplicates it prints the header and "(0 rows)":
--   workspace_id | operation_id | payment_count
--   --------------+--------------+---------------
--   (0 rows)
-- Any row it prints is a workspace_id and operation_id shared by more than one payment; the
-- unique index would fail on those rows, so inspect and resolve them before the migration.
with duplicate_keys as (
  select
    workspace_id,
    coalesce(data->>'operationId', data->'payoutTransfer'->>'operationId') as operation_id,
    count(*)::int as payment_count
  from public.payments
  where coalesce(data->>'operationId', data->'payoutTransfer'->>'operationId') is not null
  group by workspace_id, coalesce(data->>'operationId', data->'payoutTransfer'->>'operationId')
  having count(*) > 1
)
select workspace_id, operation_id, payment_count
from duplicate_keys
order by workspace_id, operation_id;
