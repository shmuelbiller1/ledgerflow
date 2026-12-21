-- Job 1 (public /make-invoice server path): server-only store for invoices saved from the public
-- free invoice maker. No workspace, no accounting record; rows are looked up by the SHA-256 of a
-- one-time `free_` capability token, expire after 30 days, and are never readable or writable by a
-- browser role. Safe to run twice.

create table if not exists public."publicFreeInvoices" (
  id text primary key
    check (char_length(id) between 1 and 120 and id ~ '^pfi_[a-f0-9]{24}$'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists "publicFreeInvoices_token_hash_idx"
  on public."publicFreeInvoices" ((data->>'tokenHash'));
create index if not exists "publicFreeInvoices_expires_idx"
  on public."publicFreeInvoices" ((data->>'expiresAt'));
alter table public."publicFreeInvoices" enable row level security;

-- No browser-writable keys: even a future broad table grant cannot let the browser write rows.
insert into public.lf_rules (table_name, allowed_keys) values ('publicFreeInvoices', '{}')
on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."publicFreeInvoices";
create trigger lf_guard before insert or update or delete on public."publicFreeInvoices"
  for each row execute function public.lf_guard();

-- Server-only: no browser read policy and no browser table privileges.
revoke all on public."publicFreeInvoices" from public, anon, authenticated, lf_sandbox;
grant select, insert, update, delete on public."publicFreeInvoices" to service_role;

-- The workspace's two-step login rule applies to this table like every other table (A8-010).
drop policy if exists two_step_login on public."publicFreeInvoices";
create policy two_step_login on public."publicFreeInvoices" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- Blank sandbox overlay for schema parity; lf_sandbox has no live SELECT privilege on this table.
do $$
begin
  if to_regclass('sandbox."publicFreeInvoices"') is null then
    call sandbox.install_overlay('publicFreeInvoices');
  end if;
end $$;
