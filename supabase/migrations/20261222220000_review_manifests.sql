-- Section F (#1470 F01/F03/F06): private frozen review manifests and their receipts.
--
-- Server-written only: no browser grants, no permissive policy, no assistant read collection.
-- The table is not a live book table; its overlay copy stays empty. Safe to run twice.

create table if not exists public."reviewManifests" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_by text generated always as (data->>'actorUid') stored,
  expires_at text generated always as (nullif(data->>'expiresAt', '')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "reviewManifests_workspace_idx"
  on public."reviewManifests" (workspace_id, created_at desc);
create index if not exists "reviewManifests_expiry_idx"
  on public."reviewManifests" (expires_at)
  where expires_at is not null;

insert into public.lf_rules (table_name, allowed_keys) values
  ('reviewManifests', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
begin
  alter table public."reviewManifests" enable row level security;
  drop trigger if exists lf_guard on public."reviewManifests";
  create trigger lf_guard before insert or update or delete on public."reviewManifests"
    for each row execute function public.lf_guard();
  revoke all on public."reviewManifests" from public, anon, authenticated, service_role;
  drop policy if exists two_step_login on public."reviewManifests";
  create policy two_step_login on public."reviewManifests" as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
end $$;

do $$
begin
  if to_regclass('sandbox."reviewManifests"') is null then
    call sandbox.install_overlay('reviewManifests');
  else
    call sandbox.configure_overlay_reads('reviewManifests');
  end if;
end $$;

comment on table public."reviewManifests" is
  'Section F frozen review manifests: immutable candidate versions, expiry, groups and receipts. Server only.';
