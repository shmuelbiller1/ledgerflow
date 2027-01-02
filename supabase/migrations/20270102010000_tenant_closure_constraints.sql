-- Phase 5 tenant-closure checks.
-- New rows must keep invoice -> customer, payment -> invoice and bill -> vendor in the same
-- workspace. The checks are per-row CHECK constraints backed by small immutable lookup
-- functions. They have no exception path: every insert or update of these document tables runs
-- them, for server and browser roles alike.
--
-- The migration is additive and safe on existing data:
--   1. it adds each constraint with NOT VALID, so existing rows are not rejected;
--   2. it finds any existing cross-workspace reference and files it in auditLogs with action
--      TENANT_CLOSURE_VIOLATION_FOUND (no row is changed or deleted);
--   3. it validates a constraint only when that table has no filed violation. If a violation
--      exists, the constraint stays NOT VALID for existing rows but still refuses every new or
--      changed row until the filed rows are repaired and the constraint is validated later.

create or replace function private.lf_invoice_customer_in_workspace(p_workspace_id text, p_data jsonb)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_workspace_id is null
      or coalesce(btrim(p_data->>'customerId'), '') = ''
      or not exists (
        select 1
          from public.customers c
         where c.id = btrim(p_data->>'customerId')
           and c.workspace_id is distinct from p_workspace_id
      );
$$;

create or replace function private.lf_bill_vendor_in_workspace(p_workspace_id text, p_data jsonb)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_workspace_id is null
      or coalesce(btrim(p_data->>'vendorId'), '') = ''
      or not exists (
        select 1
          from public.vendors v
         where v.id = btrim(p_data->>'vendorId')
           and v.workspace_id is distinct from p_workspace_id
      );
$$;

create or replace function private.lf_payment_invoice_in_workspace(p_workspace_id text, p_data jsonb)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_workspace_id is null
      or (
        (
          coalesce(btrim(p_data->>'invoiceId'), '') = ''
          or not exists (
            select 1
              from public.invoices i
             where i.id = btrim(p_data->>'invoiceId')
               and i.workspace_id is distinct from p_workspace_id
          )
        )
        and not exists (
          select 1
            from jsonb_array_elements(
              case when jsonb_typeof(p_data->'allocations') = 'array'
                   then p_data->'allocations'
                   else '[]'::jsonb
              end
            ) as a
           where coalesce(nullif(a->>'documentType', ''), 'invoice') = 'invoice'
             and coalesce(btrim(a->>'documentId'), '') <> ''
             and exists (
               select 1
                 from public.invoices i
                where i.id = btrim(a->>'documentId')
                  and i.workspace_id is distinct from p_workspace_id
             )
        )
      );
$$;

revoke execute on function private.lf_invoice_customer_in_workspace(text, jsonb) from public, anon, authenticated;
revoke execute on function private.lf_bill_vendor_in_workspace(text, jsonb) from public, anon, authenticated;
revoke execute on function private.lf_payment_invoice_in_workspace(text, jsonb) from public, anon, authenticated;
grant execute on function private.lf_invoice_customer_in_workspace(text, jsonb) to authenticated, service_role;
grant execute on function private.lf_bill_vendor_in_workspace(text, jsonb) to authenticated, service_role;
grant execute on function private.lf_payment_invoice_in_workspace(text, jsonb) to authenticated, service_role;

alter table public.invoices
  drop constraint if exists invoices_customer_same_workspace_check;
alter table public.invoices
  add constraint invoices_customer_same_workspace_check
  check (private.lf_invoice_customer_in_workspace(workspace_id, data)) not valid;

alter table public.bills
  drop constraint if exists bills_vendor_same_workspace_check;
alter table public.bills
  add constraint bills_vendor_same_workspace_check
  check (private.lf_bill_vendor_in_workspace(workspace_id, data)) not valid;

alter table public.payments
  drop constraint if exists payments_invoice_same_workspace_check;
alter table public.payments
  add constraint payments_invoice_same_workspace_check
  check (private.lf_payment_invoice_in_workspace(workspace_id, data)) not valid;

-- File every existing cross-workspace reference in the workspace audit trail. Existing rows stay
-- exactly as they are; this only records what a later validation must wait for.
insert into public."auditLogs" (id, data)
select
  'tenant_closure_' || md5(v.table_name || ':' || v.row_id || ':' || v.reference_table || ':' || v.reference_id || ':' || coalesce(v.workspace_id, '')),
  jsonb_build_object(
    'id', 'tenant_closure_' || md5(v.table_name || ':' || v.row_id || ':' || v.reference_table || ':' || v.reference_id || ':' || coalesce(v.workspace_id, '')),
    'uid', 'system',
    'userId', 'system',
    'actorUid', 'system',
    'workspaceId', coalesce(v.workspace_id, 'system'),
    'action', 'TENANT_CLOSURE_VIOLATION_FOUND',
    'entityType', v.table_name,
    'entityId', v.row_id,
    'severity', 'warning',
    'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'details', jsonb_build_object(
      'description', 'Existing row points to a record in another workspace',
      'table', v.table_name,
      'rowId', v.row_id,
      'workspaceId', v.workspace_id,
      'referenceTable', v.reference_table,
      'referenceId', v.reference_id,
      'referenceWorkspaceId', v.reference_workspace_id
    )
  )
from (
  select 'invoices'::text as table_name, i.id as row_id, i.workspace_id,
         'customers'::text as reference_table, btrim(i.data->>'customerId') as reference_id,
         c.workspace_id as reference_workspace_id
    from public.invoices i
    join public.customers c on c.id = btrim(i.data->>'customerId')
   where i.workspace_id is not null
     and coalesce(btrim(i.data->>'customerId'), '') <> ''
     and c.workspace_id is distinct from i.workspace_id
  union all
  select 'bills'::text, b.id, b.workspace_id,
         'vendors'::text, btrim(b.data->>'vendorId'),
         v.workspace_id
    from public.bills b
    join public.vendors v on v.id = btrim(b.data->>'vendorId')
   where b.workspace_id is not null
     and coalesce(btrim(b.data->>'vendorId'), '') <> ''
     and v.workspace_id is distinct from b.workspace_id
  union all
  select 'payments'::text, p.id, p.workspace_id,
         'invoices'::text, btrim(p.data->>'invoiceId'),
         i.workspace_id
    from public.payments p
    join public.invoices i on i.id = btrim(p.data->>'invoiceId')
   where p.workspace_id is not null
     and coalesce(btrim(p.data->>'invoiceId'), '') <> ''
     and i.workspace_id is distinct from p.workspace_id
  union all
  select 'payments'::text, p.id, p.workspace_id,
         'invoices'::text, btrim(a->>'documentId'),
         i.workspace_id
    from public.payments p
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(p.data->'allocations') = 'array' then p.data->'allocations' else '[]'::jsonb end
    ) as a
    join public.invoices i on i.id = btrim(a->>'documentId')
   where p.workspace_id is not null
     and coalesce(nullif(a->>'documentType', ''), 'invoice') = 'invoice'
     and coalesce(btrim(a->>'documentId'), '') <> ''
     and i.workspace_id is distinct from p.workspace_id
) v
on conflict (id) do nothing;

-- Validate each constraint when no existing violation for it was filed. A table with filed
-- violations keeps the NOT VALID constraint (new rows are still checked) and waits for repair.
do $$
begin
  if not exists (
    select 1 from public."auditLogs"
     where data->>'action' = 'TENANT_CLOSURE_VIOLATION_FOUND'
       and data->>'entityType' = 'invoices'
       and data->>'referenceTable' = 'customers'
  ) then
    alter table public.invoices validate constraint invoices_customer_same_workspace_check;
  end if;

  if not exists (
    select 1 from public."auditLogs"
     where data->>'action' = 'TENANT_CLOSURE_VIOLATION_FOUND'
       and data->>'entityType' = 'bills'
       and data->>'referenceTable' = 'vendors'
  ) then
    alter table public.bills validate constraint bills_vendor_same_workspace_check;
  end if;

  if not exists (
    select 1 from public."auditLogs"
     where data->>'action' = 'TENANT_CLOSURE_VIOLATION_FOUND'
       and data->>'entityType' = 'payments'
       and data->>'referenceTable' = 'invoices'
  ) then
    alter table public.payments validate constraint payments_invoice_same_workspace_check;
  end if;
end $$;
