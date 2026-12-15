-- #1339 integration (required by PR #1340): the `platformGrants` store the commit-boundary entitlement gate reads.
--
-- Why this table exists here, and why it is deliberately minimal: #1339 (`20261211010000_platform_grants.sql`, an
-- open PR) is the authority that owns grant records, the admin screens and the resolver. QT1's quota gate has to
-- ask *that* question — "does an active covering grant give this workspace free access?" — inside the save's
-- transaction, and a collection the server reads must have a table (CI's database coverage guard, and the
-- postgrest-shaped data layer refuses an unknown collection instead of returning an empty result).
--
-- A gate that cannot read grants must not silently charge an unlimited tenant, so the store has to exist on this
-- branch too. This migration creates exactly the storage and the access boundary #1339 defines, so whichever
-- lands first the later one is a no-op: the table has the same columns, the same `lf_rules` row (no browser-writable
-- keys), the same server-only privileges and the same two-step-login policy. If #1339's migration lands first, its
-- `create table if not exists` / `drop policy if exists` / `on conflict do update` statements all accept this
-- state; if this one lands first, its statements do the same.
--
-- Safe to run twice.

create table if not exists public."platformGrants" (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "platformGrants_uid_idx" on public."platformGrants" ((data->>'uid'));
create index if not exists "platformGrants_status_idx" on public."platformGrants" ((data->>'status'), (data->>'expiresAt'));
alter table public."platformGrants" enable row level security;

-- No allowed keys at all: browser writes are refused by the guard even if a broad grant is added later.
insert into public.lf_rules (table_name, allowed_keys) values ('platformGrants', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."platformGrants";
create trigger lf_guard before insert or update or delete on public."platformGrants"
  for each row execute function public.lf_guard();

-- Server-only: no browser read policy (a SELECT grant with no permissive policy shows zero rows) and no write
-- privileges at all. The RLS suite proves both.
revoke all on public."platformGrants" from public, anon, authenticated;
grant select on public."platformGrants" to authenticated;

-- A8-010: the workspace's two-step login rule applies here as on every other user-accessible table.
drop policy if exists two_step_login on public."platformGrants";
create policy two_step_login on public."platformGrants" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- Flo's sandbox gets the overlay with no live book read: draft-only storage, zero live exposure. The quota gate
-- reads grants from the live database on purpose, so nothing here ever decides a real charge.
do $$
begin
  if to_regclass('sandbox."platformGrants"') is null then
    call sandbox.install_overlay('platformGrants');
  end if;
end $$;
