-- #1335 (A5): durable platform access grants — the one record of who was given complimentary or
-- tester access, by whom, why, until when, and whether it was revoked. Tester stops living in audit
-- text; `bypassBilling` stays as the materialised copy the legacy gates read, but the grant is the
-- authority the resolver (src/lib/entitlements.ts) consults.
--
-- platformGrants is SERVER-ONLY: the browser never reads or writes it (admin routes serve the data).
-- Rows are person-scoped (`data->>'uid'`), not workspace-scoped; `workspaceIds` records an explicit
-- selected-workspace scope. Safe to run twice.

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

-- No allowed keys at all: browser writes are refused by the guard even if a broad grant is added later
-- (the same pattern as vendorPortalLinks / extensionRecords).
insert into public.lf_rules (table_name, allowed_keys) values ('platformGrants', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."platformGrants";
create trigger lf_guard before insert or update or delete on public."platformGrants"
  for each row execute function public.lf_guard();

-- No browser read policy: a SELECT grant with no permissive policy shows zero rows, and no write
-- privileges exist at all (the server-only loop in supabase/tests/rls.test.sql proves both).
revoke all on public."platformGrants" from public, anon, authenticated;
grant select on public."platformGrants" to authenticated;

-- The workspace's two-step login rule applies here as on every other table (A8-010).
drop policy if exists two_step_login on public."platformGrants";
create policy two_step_login on public."platformGrants" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- Flo's sandbox gets the overlay with no live read (platformGrants is not in
-- sandbox.has_live_book_read): draft-only storage, zero live exposure.
do $$
begin
  if to_regclass('sandbox."platformGrants"') is null then
    call sandbox.install_overlay('platformGrants');
  end if;
end $$;
