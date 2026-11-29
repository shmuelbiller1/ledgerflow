-- Issue #1073 §3 (INT-1): Integration Platform Core — Encrypted Connection Vault,
-- Canonical External Entity Identity Map, Sync Runs, and Quarantine Queue.
--
-- `integrationConnections` stores AES-256-GCM encrypted OAuth/API credentials per workspace.
-- `externalEntityLinks` enforces canonical 1-to-1 idempotent mapping between external provider IDs
-- and internal accounting records so retries/re-syncs never create duplicate ledger entries.
-- `integrationSyncRuns` tracks connector sync cursors, watermarks, and run telemetry.
-- `syncExceptions` quarantines unmapped or invalid external payloads for operator resolution.
--
-- All four tables are strictly server-managed: `anon`, `authenticated`, and `lf_sandbox` have zero
-- direct table privileges.

create table public."integrationConnections" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "integrationConnections_ws_provider_idx"
  on public."integrationConnections" (workspace_id, (data->>'provider'), (data->>'status'));
alter table public."integrationConnections" enable row level security;

create table public."externalEntityLinks" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists "externalEntityLinks_canonical_uniq"
  on public."externalEntityLinks" (
    workspace_id,
    (data->>'provider'),
    (data->>'connectionId'),
    (data->>'entityType'),
    (data->>'externalId')
  );
create index if not exists "externalEntityLinks_internal_idx"
  on public."externalEntityLinks" (workspace_id, (data->>'entityType'), (data->>'internalId'));
alter table public."externalEntityLinks" enable row level security;

create table public."integrationSyncRuns" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "integrationSyncRuns_ws_conn_idx"
  on public."integrationSyncRuns" (workspace_id, (data->>'connectionId'), (data->>'startedAt') desc);
alter table public."integrationSyncRuns" enable row level security;

create table public."syncExceptions" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "syncExceptions_ws_status_idx"
  on public."syncExceptions" (workspace_id, (data->>'status'), (data->>'lastSeenAt') desc);
alter table public."syncExceptions" enable row level security;

create index if not exists "webhookDeliveries_ws_sub_created_idx"
  on public."webhookDeliveries" (workspace_id, (data->>'subscriptionId'), (data->>'createdAt') desc);
create index if not exists "outboxEvents_status_processing_idx"
  on public."outboxEvents" ((data->>'status'), (data->>'processingStartedAt'));
create index if not exists "outboxEvents_ws_status_processing_idx"
  on public."outboxEvents" (workspace_id, (data->>'status'), (data->>'processingStartedAt'));

insert into public.lf_rules (table_name, allowed_keys) values
  ('integrationConnections', '{}'),
  ('externalEntityLinks', '{}'),
  ('integrationSyncRuns', '{}'),
  ('syncExceptions', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions'] loop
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
