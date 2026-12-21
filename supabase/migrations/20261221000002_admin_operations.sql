-- #1335 admin operations (#1335 E4, E6, E7, E9–E13): durable, server-only records for staff
-- invitations, support capability assignments, admin notes, tester feedback, tester environment
-- resets and data-rights requests. Every table is server-only (the admin routes serve the data);
-- browser grants are read-only with no permissive policy, so a browser session sees zero rows and
-- cannot write. Safe to run twice.

create table if not exists public."adminInvitations" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "adminInvitations_email_idx" on public."adminInvitations" ((lower(data->>'email')));
create index if not exists "adminInvitations_token_idx" on public."adminInvitations" ((data->>'tokenHash'));
create index if not exists "adminInvitations_status_idx" on public."adminInvitations" ((data->>'status'));

create table if not exists public."platformStaffRoles" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "platformStaffRoles_status_idx" on public."platformStaffRoles" ((data->>'status'));

create table if not exists public."adminNotes" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "adminNotes_target_idx" on public."adminNotes" ((data->>'targetType'), (data->>'targetId'), (data->>'createdAt'));

create table if not exists public."testerFeedback" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "testerFeedback_uid_idx" on public."testerFeedback" ((data->>'uid'), (data->>'createdAt'));

create table if not exists public."testerEnvironmentResets" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "testerEnvironmentResets_ws_idx" on public."testerEnvironmentResets" (workspace_id, (data->>'createdAt'));

create table if not exists public."dataRightsRequests" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "dataRightsRequests_subject_idx" on public."dataRightsRequests" ((data->>'subjectUid'), (data->>'createdAt'));
create index if not exists "dataRightsRequests_status_idx" on public."dataRightsRequests" ((data->>'status'));

-- Browser writes are refused on every table; server routes are the only writers.
insert into public.lf_rules (table_name, allowed_keys) values ('adminInvitations', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';
insert into public.lf_rules (table_name, allowed_keys) values ('platformStaffRoles', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';
insert into public.lf_rules (table_name, allowed_keys) values ('adminNotes', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';
insert into public.lf_rules (table_name, allowed_keys) values ('testerFeedback', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';
insert into public.lf_rules (table_name, allowed_keys) values ('testerEnvironmentResets', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';
insert into public.lf_rules (table_name, allowed_keys) values ('dataRightsRequests', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

do $$
declare t text;
begin
  foreach t in array array['adminInvitations', 'platformStaffRoles', 'adminNotes', 'testerFeedback', 'testerEnvironmentResets', 'dataRightsRequests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop trigger if exists lf_guard on public.%I', t);
    execute format('create trigger lf_guard before insert or update or delete on public.%I for each row execute function public.lf_guard()', t);
    execute format('drop policy if exists two_step_login on public.%I', t);
    execute format('create policy two_step_login on public.%I as restrictive for all to authenticated using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))', t);
  end loop;
end $$;

-- Flo's sandbox gets draft-only overlay storage; no live book read.
do $$
declare t text;
begin
  foreach t in array array['adminInvitations', 'platformStaffRoles', 'adminNotes', 'testerFeedback', 'testerEnvironmentResets', 'dataRightsRequests'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      execute format('call sandbox.install_overlay(%L)', t);
    end if;
  end loop;
end $$;
