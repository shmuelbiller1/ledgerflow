-- QT1 (#1337, FINDINGS PR-017): the API transaction quota's meter.
--
-- The quota (workspaces.apiQuotaMonthlyLimitCents) used to be enforced as count(*) of every row in
-- public.transactions, ever: invoice accruals, payments, cost of goods sold and reversals counted toward it
-- while only the manual journal paths were refused. It now meters what it refuses — the journal entries saved
-- by the gated paths (journal.create, POST /transactions, POST /transactions/batch-create) — per UTC month.
--
-- One counter row per workspace per month. It is written only inside the same transaction as the entry it
-- counts, so two requests holding the last slot cannot both pass, and it never decreases, so editing an entry,
-- removing its metadata or deleting it cannot give the quota back.
--
-- Server-only: the guard trigger and the lf_rules row below refuse every browser write (the server connects as
-- a privileged role and bypasses both, exactly as for idempotencyKeys).

do $$
begin
  create table if not exists public."quotaMeters" (
    id text primary key
      check (char_length(id) between 1 and 127 and id !~ '[[:space:][:cntrl:]]'),
    data jsonb not null default '{}'::jsonb,
    workspace_id text generated always as (data->>'workspaceId') stored,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  execute 'create index if not exists "quotaMeters_ws_idx" on public."quotaMeters" (workspace_id)';
  execute 'create index if not exists "quotaMeters_ws_month_idx" on public."quotaMeters" (workspace_id, (data->>''month''))';
  execute 'alter table public."quotaMeters" enable row level security';
  -- members may read their workspace's counter (the usage screen); nobody writes it from the browser
  -- the same read policy the other document tables carry (`to authenticated`, the member check)
  execute 'create policy member_read on public."quotaMeters" for select to authenticated using (public.lf_is_member(workspace_id))';
  -- the generic guard trigger refuses every field the client is not allowed to write; no keys are allowed
  insert into public.lf_rules (table_name, allowed_keys)
    values ('quotaMeters', '{}')
    on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;
end $$;
