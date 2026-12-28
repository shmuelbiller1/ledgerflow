-- Connect your AI funnel counts (plain-language connect page, setup and overview prompts).
--
-- One row for a coded person and stage: seen, started (copied the address) and finished
-- (connected an assistant). No book data, email or workspace name is kept; personKey is an
-- HMAC-SHA256 of the signed-in person's id, keyed with the server's secret (SYSTEM_SALT), so a
-- list of users cannot be used to work out who a row is. workspaceId only lets a workspace purge
-- remove its rows. Server-written only: no browser grants, no permissive policy and no assistant
-- read collection. Safe to run twice.

create table if not exists public."connectAiEvents" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  stage text generated always as (data->>'stage') stored,
  person_key text generated always as (data->>'personKey') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint connect_ai_events_stage_check check (stage in ('seen', 'started', 'finished'))
);

create index if not exists "connectAiEvents_stage_person_idx"
  on public."connectAiEvents" (stage, person_key);
create index if not exists "connectAiEvents_workspace_idx"
  on public."connectAiEvents" (workspace_id);

insert into public.lf_rules (table_name, allowed_keys) values
  ('connectAiEvents', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
begin
  alter table public."connectAiEvents" enable row level security;
  drop trigger if exists lf_guard on public."connectAiEvents";
  create trigger lf_guard before insert or update or delete on public."connectAiEvents"
    for each row execute function public.lf_guard();
  revoke all on public."connectAiEvents" from public, anon, authenticated, service_role;
  drop policy if exists two_step_login on public."connectAiEvents";
  create policy two_step_login on public."connectAiEvents" as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
end $$;

do $$
begin
  if to_regclass('sandbox."connectAiEvents"') is null then
    call sandbox.install_overlay('connectAiEvents');
  else
    call sandbox.configure_overlay_reads('connectAiEvents');
  end if;
end $$;

comment on table public."connectAiEvents" is
  'Connect your AI funnel counts: one coded person key per stage (seen, started, finished). Server only; no book data.';
