-- Section E (#1470): private records for external-assistant clients, grants and partner evidence.
--
-- Three server-managed tables:
--   agentClients  — an owner-registered external client for one workspace (name, version, status).
--   agentGrants   — one independently revocable consent grant per client and workspace. Holds the
--                   operation, field, source, purpose and budget limits, expiry, token version,
--                   one-time code hash, refresh hash, usage counters and last access/error.
--   agentEvidence — evidence submitted by a partner through a grant. Unverified partner source
--                   namespace, canonical content hash, duplicate state and the draft proposal link.
--
-- None of these tables is a browser-readable collection, a sandbox overlay or an assistant read
-- collection: browser roles get no privileges, no permissive policy and no allowed browser keys.
-- A person reads or manages them only through the server's settings and review routes.
-- Safe to run twice.

create table if not exists public."agentClients" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  client_id text generated always as (data->>'clientId') stored,
  status text generated always as (data->>'status') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_clients_status_check check (status in ('active', 'disabled'))
);

create unique index if not exists "agentClients_ws_client_uniq"
  on public."agentClients" (workspace_id, client_id);
create index if not exists "agentClients_ws_created_idx"
  on public."agentClients" (workspace_id, (data->>'createdAt') desc);

create table if not exists public."agentGrants" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  client_id text generated always as (data->>'clientId') stored,
  person_id text generated always as (data->>'personId') stored,
  status text generated always as (data->>'status') stored,
  expires_at text generated always as (data->>'expiresAt') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_grants_status_check check (status in ('active', 'revoked', 'expired'))
);

-- One independently revocable grant per client and workspace, as the grant lifecycle requires.
create unique index if not exists "agentGrants_ws_client_uniq"
  on public."agentGrants" (workspace_id, client_id);
create index if not exists "agentGrants_ws_person_idx"
  on public."agentGrants" (workspace_id, person_id);
create index if not exists "agentGrants_ws_status_idx"
  on public."agentGrants" (workspace_id, status, (data->>'expiresAt'));

create table if not exists public."agentEvidence" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  grant_id text generated always as (data->>'grantId') stored,
  client_id text generated always as (data->>'clientId') stored,
  status text generated always as (data->>'status') stored,
  idempotency_key text generated always as (data->>'idempotencyKey') stored,
  canonical_source_id text generated always as (data->>'canonicalSourceId') stored,
  content_hash text generated always as (data->>'contentHash') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_evidence_status_check check (status in ('submitted', 'proposed', 'needs_review'))
);

create unique index if not exists "agentEvidence_grant_key_uniq"
  on public."agentEvidence" (workspace_id, grant_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists "agentEvidence_ws_source_idx"
  on public."agentEvidence" (workspace_id, canonical_source_id);
create index if not exists "agentEvidence_ws_grant_created_idx"
  on public."agentEvidence" (workspace_id, grant_id, (data->>'createdAt') desc);
create index if not exists "agentEvidence_ws_created_idx"
  on public."agentEvidence" (workspace_id, (data->>'createdAt') desc);
create index if not exists "agentEvidence_retention_idx"
  on public."agentEvidence" ((data->>'retainUntil'));

-- Server-written only. No browser grants, no permissive policy, no allowed keys for browser writes.
insert into public.lf_rules (table_name, allowed_keys) values
  ('agentClients', '{}'),
  ('agentGrants', '{}'),
  ('agentEvidence', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['agentClients', 'agentGrants', 'agentEvidence'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop trigger if exists lf_guard on public.%I', t);
    execute format(
      'create trigger lf_guard before insert or update or delete on public.%I '
      'for each row execute function public.lf_guard()',
      t
    );
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('drop policy if exists two_step_login on public.%I', t);
    execute format(
      'create policy two_step_login on public.%I as restrictive for all to authenticated '
      'using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))',
      t
    );
  end loop;
end $$;

-- Storage contract only: every public document table needs an overlay copy and a sandbox_read view.
-- None of these tables is in sandbox.has_live_book_read, so this grants no live read: the sandbox
-- role sees only its own empty drafts and partner rows never enter an overlay.
do $$
declare
  t text;
begin
  foreach t in array array['agentClients', 'agentGrants', 'agentEvidence'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    else
      call sandbox.configure_overlay_reads(t);
    end if;
  end loop;
end $$;

comment on table public."agentClients" is
  'Section E private external-assistant client registrations. Server only; never browser-readable.';
comment on table public."agentGrants" is
  'Section E private external-assistant grants: scoped consent, expiry, token versions, code/refresh hashes and usage. Server only.';
comment on table public."agentEvidence" is
  'Section E private partner-submitted evidence and its draft bill proposal link. Server only; never a second bill or a live posting.';
