-- G-17 (#1207) step 1: vendor bill-upload links and the inbox they fill (docs/design/G-17-vendor-portal-upload.md).
--
-- vendorPortalLinks: one row per link. Holds the SHA-256 of the token (never the token), the workspace and the
--   vendor the link is fixed to, its expiry and whether it was revoked. Written only by the server commands
--   vendor.portallinkcreate / vendor.portallinkrevoke; the public upload route finds a link by its hash.
-- vendorUploads: the inbox. One row per file a vendor sent (pending, accepted or rejected). Written only by the
--   server (the upload route and the accept / reject commands in later steps); nothing in it is ever posted on
--   its own.
-- Members read both; nobody writes them from the browser (RLS like periodClosings). Idempotent.

create table if not exists public."vendorPortalLinks" (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists "vendorPortalLinks_hash_idx" on public."vendorPortalLinks" ((data->>'tokenHash'));
create index if not exists "vendorPortalLinks_ws_idx" on public."vendorPortalLinks" (workspace_id, (data->>'vendorId'));
alter table public."vendorPortalLinks" enable row level security;

create table if not exists public."vendorUploads" (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "vendorUploads_ws_idx" on public."vendorUploads" (workspace_id, (data->>'status'), (data->>'vendorId'));
create index if not exists "vendorUploads_sha_idx" on public."vendorUploads" (workspace_id, (data->>'vendorId'), (data->>'sha256'));
alter table public."vendorUploads" enable row level security;

-- no browser writes (no insert/update/delete policies); the rows exist for the guard trigger, and allow no
-- keys at all (like extensionRecords), so a later broad grant would still find the guard closed
insert into public.lf_rules (table_name, allowed_keys) values ('vendorPortalLinks', '{}'), ('vendorUploads', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."vendorPortalLinks";
create trigger lf_guard before insert or update or delete on public."vendorPortalLinks"
  for each row execute function public.lf_guard();
drop trigger if exists lf_guard on public."vendorUploads";
create trigger lf_guard before insert or update or delete on public."vendorUploads"
  for each row execute function public.lf_guard();

drop policy if exists member_read on public."vendorPortalLinks";
create policy member_read on public."vendorPortalLinks" for select to authenticated
  using (public.lf_is_member(workspace_id));
drop policy if exists member_read on public."vendorUploads";
create policy member_read on public."vendorUploads" for select to authenticated
  using (public.lf_is_member(workspace_id));

revoke all on public."vendorPortalLinks" from public, anon, authenticated;
revoke all on public."vendorUploads" from public, anon, authenticated;
grant select on public."vendorPortalLinks" to authenticated;
grant select on public."vendorUploads" to authenticated;

-- the workspace's two-step login rule applies here as on every other table, and Flo's sandbox gets an
-- overlay with no live reads (neither table is in sandbox.has_live_book_read: link hashes and vendor files
-- are not book data)
do $$
declare t text;
begin
  foreach t in array array['vendorPortalLinks', 'vendorUploads'] loop
    execute format('drop policy if exists two_step_login on public.%I', t);
    execute format('create policy two_step_login on public.%I as restrictive for all to authenticated
      using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))', t);
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    end if;
  end loop;
end $$;
