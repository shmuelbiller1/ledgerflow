-- Section D (#1470): private queue and workflow records for evidence intake and recoverable runs.
--
-- Two server-managed tables:
--   backgroundJobs — F-24 durable queue: a scoped idempotency key, tenant/kind scoped uniqueness,
--                    hot claim indexes and lease recovery.
--   agentRuns      — progress and proposed/prepared steps for a person-triggered workflow.
--
-- Neither table is installed as a sandbox overlay, neither is in sandbox.has_live_book_read, and the
-- assistant's reviewed read-collection list does not include them. Browser roles get no privileges.
-- Retention rule (enforced by the worker and recorded per row in `data.retainUntil`):
--   succeeded/cancelled rows 30 days after completion; dead_letter rows 90 days after completion.
--
-- Safe to run twice.

create table if not exists public."backgroundJobs" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  kind text generated always as (data->>'kind') stored,
  status text generated always as (data->>'status') stored,
  idempotency_key text generated always as (data->>'idempotencyKey') stored,
  payload_hash text generated always as (data->>'payloadHash') stored,
  next_run_at text generated always as (nullif(data->>'nextRunAt', '')) stored,
  lease_expires_at text generated always as (nullif(data->>'leaseExpiresAt', '')) stored,
  lease_token text generated always as (data->>'leaseToken') stored,
  attempt integer generated always as (coalesce((data->>'attempt')::integer, 0)) stored,
  max_attempts integer generated always as (coalesce((data->>'maxAttempts')::integer, 5)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint background_jobs_status_check check (
    status in ('queued', 'running', 'succeeded', 'failed_retryable', 'dead_letter', 'cancelled')
  ),
  constraint background_jobs_attempt_bounds check (attempt >= 0 and max_attempts between 1 and 10)
);

-- Scoped key: one queue entry per workspace, kind and caller idempotency key.
create unique index if not exists "backgroundJobs_scoped_key_uniq"
  on public."backgroundJobs" (workspace_id, kind, idempotency_key);

-- Claim and stale-lease recovery indexes (F-24). Partial indexes skip settled rows.
create index if not exists "backgroundJobs_claim_idx"
  on public."backgroundJobs" (next_run_at asc, created_at asc)
  where status in ('queued', 'failed_retryable');
create index if not exists "backgroundJobs_stale_lease_idx"
  on public."backgroundJobs" (lease_expires_at asc)
  where status = 'running';
create index if not exists "backgroundJobs_ws_status_idx"
  on public."backgroundJobs" (workspace_id, status, (data->>'updatedAt') desc);
create index if not exists "backgroundJobs_retention_idx"
  on public."backgroundJobs" ((data->>'retainUntil'))
  where status in ('succeeded', 'cancelled', 'dead_letter');

create table if not exists public."agentRuns" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  job_id text generated always as (data->>'jobId') stored,
  status text generated always as (data->>'status') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_runs_status_check check (
    status in ('queued', 'running', 'waiting_retry', 'succeeded', 'failed', 'cancelled')
  )
);

create unique index if not exists "agentRuns_ws_job_uniq"
  on public."agentRuns" (workspace_id, job_id);
create index if not exists "agentRuns_ws_created_idx"
  on public."agentRuns" (workspace_id, (data->>'createdAt') desc);
create index if not exists "agentRuns_status_idx"
  on public."agentRuns" (status, (data->>'updatedAt'));
create index if not exists "agentRuns_retention_idx"
  on public."agentRuns" ((data->>'retainUntil'))
  where status in ('succeeded', 'failed', 'cancelled');

-- Server-written only. No browser grants, no permissive policy, no allowed keys for browser writes.
insert into public.lf_rules (table_name, allowed_keys) values
  ('backgroundJobs', '{}'),
  ('agentRuns', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['backgroundJobs', 'agentRuns'] loop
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
-- Neither queue table is in sandbox.has_live_book_read, so this grants no live read: the sandbox role
-- sees only its own empty drafts, and queue/run rows never enter an overlay. The assistant read-tool
-- collections stay closed to both tables.
do $$
declare
  t text;
begin
  foreach t in array array['backgroundJobs', 'agentRuns'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    else
      call sandbox.configure_overlay_reads(t);
    end if;
  end loop;
end $$;

comment on table public."backgroundJobs" is
  'F-24 private queue: lease/claim/retry rows for user-triggered work. Server only; never a sandbox overlay or assistant read collection.';
comment on table public."agentRuns" is
  'SD-1 private workflow progress for user-triggered jobs. Server only; exposes a redacted person view through the workspace API.';
