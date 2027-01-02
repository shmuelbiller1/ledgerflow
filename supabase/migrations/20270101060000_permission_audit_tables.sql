-- Authz audit tables for the permission redesign: authzDecisions and authorityEvents.
-- Server-written only: no browser grants, no allowed keys for browser writes.

create table if not exists public."authzDecisions" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "authzDecisions_ws_at_idx"
  on public."authzDecisions" (workspace_id, (data->>'at') desc);

create table if not exists public."authorityEvents" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "authorityEvents_ws_at_idx"
  on public."authorityEvents" (workspace_id, (data->>'at') desc);

insert into public.lf_rules (table_name, allowed_keys) values
  ('authzDecisions', '{}'),
  ('authorityEvents', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['authzDecisions', 'authorityEvents'] loop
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

do $$
declare
  t text;
begin
  foreach t in array array['authzDecisions', 'authorityEvents'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      execute format('call sandbox.install_overlay(%L)', t);
    else
      execute format('call sandbox.configure_overlay_reads(%L)', t);
    end if;
  end loop;
end $$;
