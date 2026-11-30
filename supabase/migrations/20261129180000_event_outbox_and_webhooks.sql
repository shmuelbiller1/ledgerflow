-- Issue #1073 §2 (EVT-1): Transactional domain event outbox and signed outbound webhooks.
-- `outboxEvents` is staged inside the same database transaction as the owning command mutation, then
-- drained post-commit and swept by the daily scheduler. `webhookSubscriptions` stores encrypted
-- HMAC-SHA256 signing secrets per workspace, and `webhookDeliveries` records delivery attempts,
-- latency, HTTP status, and dead-letter state.
--
-- All three collections are strictly server-managed: browser roles (`anon`, `authenticated`) and
-- the assistant sandbox role (`lf_sandbox`) have zero direct live read or write access.

create table public."outboxEvents" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "outboxEvents_ws_status_idx"
  on public."outboxEvents" (workspace_id, (data->>'status'), (data->>'nextAttemptAt'));
create index if not exists "outboxEvents_sweep_idx"
  on public."outboxEvents" ((data->>'status'), (data->>'nextAttemptAt'));
alter table public."outboxEvents" enable row level security;

create table public."webhookSubscriptions" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "webhookSubscriptions_ws_idx"
  on public."webhookSubscriptions" (workspace_id, (data->>'enabled'));
alter table public."webhookSubscriptions" enable row level security;

create table public."webhookDeliveries" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "webhookDeliveries_ws_sub_idx"
  on public."webhookDeliveries" (workspace_id, (data->>'subscriptionId'), (data->>'createdAt') desc);
create index if not exists "webhookDeliveries_status_idx"
  on public."webhookDeliveries" ((data->>'status'), (data->>'nextAttemptAt'));
alter table public."webhookDeliveries" enable row level security;

-- Register server-only rules (empty allowed_keys refuses any client RPC write).
insert into public.lf_rules (table_name, allowed_keys) values
  ('outboxEvents', '{}'),
  ('webhookSubscriptions', '{}'),
  ('webhookDeliveries', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['outboxEvents', 'webhookSubscriptions', 'webhookDeliveries'] loop
    execute format('drop trigger if exists lf_guard on public.%I', t);
    execute format(
      'create trigger lf_guard before insert or update or delete on public.%I '
      'for each row execute function public.lf_guard()',
      t
    );
    execute format('drop policy if exists two_step_login on public.%I', t);
    execute format(
      'create policy two_step_login on public.%I as restrictive for all to authenticated '
      'using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))',
      t
    );
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    call sandbox.install_overlay(t);
  end loop;
end $$;
