-- Issue #1073 §4 (DB-1) & §5 (EXT-1):
-- 1. Generated scalar columns (`book_date`, `status`, `party_id`) and composite indexes on hot tables
--    (`transactions`, `invoices`, `bills`, `payments`, `bankLines`) + sandbox parity.
-- 2. Trigger-maintained `public.transaction_lines` & `sandbox.transaction_lines` relational projection
--    table with `(workspace_id, is_postable, account_id, book_date)` B-tree + `GIN (dimensions)` indexes,
--    one-time backfill, and server-only `lf_rebuild_workspace_transaction_lines` restore verifier.
-- 3. `public."extensionRecords"` (+ sandbox overlay) workspace-and-extension-scoped capability store
--    with strict server-only RLS.

-- ============================================================================
-- 1. Hot-table scalar generated columns and composite indexes (DB-1 item 1)
-- ============================================================================

alter table public."transactions"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'completed'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), ''),
      nullif(btrim(data->>'partyId'), '')
    )
  ) stored;

alter table sandbox."transactions"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'completed'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), ''),
      nullif(btrim(data->>'partyId'), '')
    )
  ) stored;

create index if not exists "transactions_ws_status_book_date_idx"
  on public."transactions" (workspace_id, status, book_date);
create index if not exists "transactions_ws_party_book_date_idx"
  on public."transactions" (workspace_id, party_id, book_date)
  where party_id is not null;

alter table public."invoices"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'draft'))) stored,
  add column if not exists party_id text generated always as (nullif(btrim(data->>'customerId'), '')) stored;

alter table sandbox."invoices"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'draft'))) stored,
  add column if not exists party_id text generated always as (nullif(btrim(data->>'customerId'), '')) stored;

create index if not exists "invoices_ws_status_book_date_idx"
  on public."invoices" (workspace_id, status, book_date);
create index if not exists "invoices_ws_party_book_date_idx"
  on public."invoices" (workspace_id, party_id, book_date)
  where party_id is not null;

alter table public."bills"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'draft'))) stored,
  add column if not exists party_id text generated always as (nullif(btrim(data->>'vendorId'), '')) stored;

alter table sandbox."bills"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'draft'))) stored,
  add column if not exists party_id text generated always as (nullif(btrim(data->>'vendorId'), '')) stored;

create index if not exists "bills_ws_status_book_date_idx"
  on public."bills" (workspace_id, status, book_date);
create index if not exists "bills_ws_party_book_date_idx"
  on public."bills" (workspace_id, party_id, book_date)
  where party_id is not null;

alter table public."payments"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'completed'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'partyId'), ''),
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), '')
    )
  ) stored;

alter table sandbox."payments"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'completed'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'partyId'), ''),
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), '')
    )
  ) stored;

create index if not exists "payments_ws_status_book_date_idx"
  on public."payments" (workspace_id, status, book_date);
create index if not exists "payments_ws_party_book_date_idx"
  on public."payments" (workspace_id, party_id, book_date)
  where party_id is not null;

alter table public."bankLines"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'unmatched'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'partyId'), ''),
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), '')
    )
  ) stored;

alter table sandbox."bankLines"
  add column if not exists book_date text generated always as (left(coalesce(data->>'date', ''), 10)) stored,
  add column if not exists status text generated always as (lower(coalesce(nullif(btrim(data->>'status'), ''), 'unmatched'))) stored,
  add column if not exists party_id text generated always as (
    coalesce(
      nullif(btrim(data->>'partyId'), ''),
      nullif(btrim(data->>'customerId'), ''),
      nullif(btrim(data->>'vendorId'), '')
    )
  ) stored;

create index if not exists "bankLines_ws_status_book_date_idx"
  on public."bankLines" (workspace_id, status, book_date);

-- ============================================================================
-- 2. Trigger-maintained transaction_lines relational projection (DB-1 item 2)
-- ============================================================================

create table if not exists public.transaction_lines (
  workspace_id text not null,
  transaction_id text not null,
  line_idx integer not null check (line_idx >= 0),
  id text generated always as (transaction_id || ':' || line_idx::text) stored,
  book_date text not null,
  is_postable boolean not null,
  account_id text not null,
  amount_cents bigint not null,
  base_amount_cents bigint not null,
  party_id text,
  project_id text,
  dimensions jsonb not null default '{}'::jsonb,
  primary key (workspace_id, transaction_id, line_idx)
);

create index if not exists transaction_lines_ws_postable_acct_date_idx
  on public.transaction_lines (workspace_id, is_postable, account_id, book_date);
create index if not exists transaction_lines_ws_postable_date_idx
  on public.transaction_lines (workspace_id, is_postable, book_date);
create index if not exists transaction_lines_ws_party_date_idx
  on public.transaction_lines (workspace_id, is_postable, party_id, book_date)
  where party_id is not null;
create index if not exists transaction_lines_ws_project_date_idx
  on public.transaction_lines (workspace_id, is_postable, project_id, book_date)
  where project_id is not null;
create index if not exists transaction_lines_dimensions_gin_idx
  on public.transaction_lines using gin (dimensions jsonb_path_ops);

alter table public.transaction_lines enable row level security;
drop policy if exists two_step_login on public.transaction_lines;
create policy two_step_login on public.transaction_lines as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
revoke all on public.transaction_lines from public, anon, authenticated, service_role, lf_sandbox;

create table if not exists sandbox.transaction_lines (
  sandbox_id uuid not null references sandbox.sandboxes(id) on delete cascade,
  workspace_id text not null,
  transaction_id text not null,
  line_idx integer not null check (line_idx >= 0),
  id text generated always as (transaction_id || ':' || line_idx::text) stored,
  book_date text not null,
  is_postable boolean not null,
  account_id text not null,
  amount_cents bigint not null,
  base_amount_cents bigint not null,
  party_id text,
  project_id text,
  dimensions jsonb not null default '{}'::jsonb,
  primary key (sandbox_id, workspace_id, transaction_id, line_idx)
);

create index if not exists sandbox_transaction_lines_acct_date_idx
  on sandbox.transaction_lines (sandbox_id, workspace_id, is_postable, account_id, book_date);

alter table sandbox.transaction_lines enable row level security;
revoke all on sandbox.transaction_lines from public, anon, authenticated, service_role;
grant select, insert, update, delete on sandbox.transaction_lines to lf_sandbox;
drop policy if exists scoped_overlay on sandbox.transaction_lines;
create policy scoped_overlay on sandbox.transaction_lines to lf_sandbox
  using (sandbox_id = (select sandbox.active_id()) and (select sandbox.active_workspace()) is not null)
  with check (sandbox_id = (select sandbox.active_id()) and workspace_id = (select sandbox.active_workspace()));

-- Predicate matching isPostable() in src/lib/txFilters.ts and lf_enforce_balanced_ledger().
-- Always returns a non-null boolean even when optional metadata flags are absent or null.
create or replace function public.lf_tx_is_postable(tx_id text, ws text, data jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce((
    coalesce(ws, '') <> ''
    and ws not in ('simulation', 'ghost-workspace')
    and coalesce(tx_id, '') not like 'ghost-%'
    and lower(coalesce(nullif(btrim(data->>'status'), ''), 'completed')) not in ('draft', 'void', 'failed', 'deleted')
    and not (
      coalesce(data, '{}'::jsonb) ? 'deletedAt'
      and data->'deletedAt' <> 'null'::jsonb
      and coalesce(data->>'deletedAt', '') <> ''
    )
    and not coalesce(
      case
        when jsonb_typeof(data->'metadata'->'isYearEndClose') = 'boolean'
        then (data->'metadata'->>'isYearEndClose')::boolean
        else false
      end,
      false
    )
    and not coalesce(
      case
        when jsonb_typeof(data->'metadata'->'isGhost') = 'boolean'
        then (data->'metadata'->>'isGhost')::boolean
        else false
      end,
      false
    )
    and coalesce(data->>'type', '') <> 'forecast'
  ), false)
$$;

revoke execute on function public.lf_tx_is_postable(text, text, jsonb)
  from public, anon, authenticated, service_role, lf_sandbox;

create or replace function public.lf_extract_transaction_lines(tx_id text, ws text, data jsonb)
returns table (
  workspace_id text,
  transaction_id text,
  line_idx integer,
  book_date text,
  is_postable boolean,
  account_id text,
  amount_cents bigint,
  base_amount_cents bigint,
  party_id text,
  project_id text,
  dimensions jsonb
)
language plpgsql immutable set search_path = ''
as $$
declare
  postable boolean;
  entry_date text;
  entry_party text;
  entry_project text;
  entry_dims jsonb := '{}'::jsonb;
  fx_rate numeric := 1;
  elem jsonb;
  idx integer := 0;
  amt bigint;
  base_amt bigint;
  line_rate numeric;
  line_dims jsonb;
begin
  if coalesce(ws, '') = '' or coalesce(tx_id, '') = '' then
    return;
  end if;
  if data is null or jsonb_typeof(data->'lines') <> 'array' then
    return;
  end if;

  postable := coalesce(public.lf_tx_is_postable(tx_id, ws, data), false);
  entry_date := left(coalesce(data->>'date', ''), 10);
  entry_party := coalesce(
    nullif(btrim(data->>'customerId'), ''),
    nullif(btrim(data->>'vendorId'), ''),
    nullif(btrim(data->>'partyId'), '')
  );
  entry_project := coalesce(
    nullif(btrim(data->>'projectId'), ''),
    nullif(btrim(data->>'project'), '')
  );
  if jsonb_typeof(data->'dimensions') = 'object' then
    entry_dims := data->'dimensions';
  end if;
  if jsonb_typeof(data->'exchangeRate') = 'number' then
    fx_rate := coalesce((data->>'exchangeRate')::numeric, 1);
    if fx_rate <= 0 then fx_rate := 1; end if;
  end if;

  for elem in select value from jsonb_array_elements(data->'lines') loop
    if jsonb_typeof(elem) = 'object' then
      if (elem->>'amountCents') ~ '^-?[0-9]+$' then
        amt := (elem->>'amountCents')::bigint;
      elsif (elem->>'amountCents') ~ '^-?[0-9]+(\.[0-9]+)?$' then
        amt := round((elem->>'amountCents')::numeric)::bigint;
      else
        amt := 0;
      end if;

      if (elem->>'baseAmountCents') ~ '^-?[0-9]+$' then
        base_amt := (elem->>'baseAmountCents')::bigint;
      else
        line_rate := fx_rate;
        if jsonb_typeof(elem->'exchangeRate') = 'number' then
          line_rate := coalesce((elem->>'exchangeRate')::numeric, fx_rate);
          if line_rate <= 0 then line_rate := fx_rate; end if;
        end if;
        base_amt := floor(amt::numeric * line_rate + 0.5)::bigint;
      end if;

      line_dims := entry_dims;
      if jsonb_typeof(elem->'dimensions') = 'object' then
        line_dims := line_dims || (elem->'dimensions');
      end if;
      if nullif(btrim(elem->>'class'), '') is not null and not (line_dims ? 'class') then
        line_dims := line_dims || jsonb_build_object('class', btrim(elem->>'class'));
      end if;
      if nullif(btrim(elem->>'location'), '') is not null and not (line_dims ? 'location') then
        line_dims := line_dims || jsonb_build_object('location', btrim(elem->>'location'));
      end if;

      workspace_id := ws;
      transaction_id := tx_id;
      line_idx := idx;
      book_date := entry_date;
      is_postable := postable;
      account_id := coalesce(elem->>'accountId', '');
      amount_cents := amt;
      base_amount_cents := base_amt;
      party_id := coalesce(
        nullif(btrim(elem->>'partyId'), ''),
        nullif(btrim(elem->>'customerId'), ''),
        nullif(btrim(elem->>'vendorId'), ''),
        entry_party
      );
      project_id := coalesce(
        nullif(btrim(elem->>'projectId'), ''),
        nullif(btrim(elem->>'project'), ''),
        entry_project
      );
      dimensions := line_dims;
      return next;
    end if;
    idx := idx + 1;
  end loop;
end;
$$;

revoke execute on function public.lf_extract_transaction_lines(text, text, jsonb)
  from public, anon, authenticated, service_role, lf_sandbox;

create or replace function public.lf_sync_transaction_lines()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_ws text;
  new_ws text;
begin
  if tg_table_schema = 'sandbox' then
    if tg_op in ('UPDATE', 'DELETE') then
      old_ws := coalesce(old.workspace_id, old.data->>'workspaceId', '');
      delete from sandbox.transaction_lines
       where sandbox_id = old.sandbox_id
         and workspace_id = old_ws
         and transaction_id = old.id;
    end if;
    if tg_op in ('INSERT', 'UPDATE') and not coalesce(new.deleted, false) then
      new_ws := coalesce(new.workspace_id, new.data->>'workspaceId', '');
      insert into sandbox.transaction_lines (
        sandbox_id, workspace_id, transaction_id, line_idx, book_date, is_postable,
        account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
      )
      select
        new.sandbox_id, p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
        p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
      from public.lf_extract_transaction_lines(new.id, new_ws, new.data) p;
    end if;
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    old_ws := coalesce(old.workspace_id, old.data->>'workspaceId', '');
    delete from public.transaction_lines
     where workspace_id = old_ws
       and transaction_id = old.id;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    new_ws := coalesce(new.workspace_id, new.data->>'workspaceId', '');
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public.lf_extract_transaction_lines(new.id, new_ws, new.data) p;
  end if;

  return null;
end;
$$;

revoke execute on function public.lf_sync_transaction_lines()
  from public, anon, authenticated, service_role, lf_sandbox;

drop trigger if exists lf_sync_transaction_lines on public."transactions";
create trigger lf_sync_transaction_lines
  after insert or update or delete on public."transactions"
  for each row execute function public.lf_sync_transaction_lines();

drop trigger if exists lf_sync_transaction_lines on sandbox."transactions";
create trigger lf_sync_transaction_lines
  after insert or update or delete on sandbox."transactions"
  for each row execute function public.lf_sync_transaction_lines();

-- Rebuild and verify transaction_lines projection for one workspace (or all workspaces when null).
create or replace function public.lf_rebuild_workspace_transaction_lines(target_ws text default null)
returns bigint
language plpgsql set search_path = ''
as $$
declare
  projected_count bigint := 0;
begin
  if target_ws is null then
    delete from public.transaction_lines;
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public."transactions" t
    cross join lateral public.lf_extract_transaction_lines(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data
    ) p;
    select count(*) into projected_count from public.transaction_lines;
  else
    delete from public.transaction_lines where workspace_id = target_ws;
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public."transactions" t
    cross join lateral public.lf_extract_transaction_lines(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data
    ) p
    where t.workspace_id = target_ws;
    select count(*) into projected_count from public.transaction_lines where workspace_id = target_ws;
  end if;
  return projected_count;
end;
$$;

revoke execute on function public.lf_rebuild_workspace_transaction_lines(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- One-time backfill of existing rows in public.transactions.
select public.lf_rebuild_workspace_transaction_lines(null);

-- ============================================================================
-- 3. EXT-1 capability-scoped extensionRecords store + sandbox overlay
-- ============================================================================

create table public."extensionRecords" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  extension_id text generated always as (nullif(btrim(data->>'extensionId'), '')) stored,
  record_key text generated always as (nullif(btrim(data->>'key'), '')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists "extensionRecords_ws_ext_key_uniq"
  on public."extensionRecords" (workspace_id, extension_id, record_key)
  where extension_id is not null and record_key is not null;
create index if not exists "extensionRecords_ws_ext_idx"
  on public."extensionRecords" (workspace_id, extension_id);
alter table public."extensionRecords" enable row level security;

insert into public.lf_rules (table_name, allowed_keys) values
  ('extensionRecords', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
begin
  drop trigger if exists lf_guard on public."extensionRecords";
  create trigger lf_guard before insert or update or delete on public."extensionRecords"
    for each row execute function public.lf_guard();
  drop policy if exists two_step_login on public."extensionRecords";
  create policy two_step_login on public."extensionRecords" as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
  revoke all on public."extensionRecords" from public, anon, authenticated;
  call sandbox.install_overlay('extensionRecords');
end $$;
