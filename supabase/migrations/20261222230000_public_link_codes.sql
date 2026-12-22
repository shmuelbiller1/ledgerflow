-- #1513 LB-28 (owner's decision, 22 Dec): the codes in payment and customer-portal links are bearer
-- credentials, and every member can read them on the invoice and customer rows. They move to this table,
-- which only the server reads. This first step only creates it: nothing is copied or removed, so no link
-- and no deployed code is affected. The server starts using it, and a later migration moves the codes.

create table if not exists public."publicLinkCodes" (
  id text primary key check (char_length(id) between 3 and 200),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "publicLinkCodes_ws_idx" on public."publicLinkCodes" (workspace_id);
-- a public page finds its record by the code, so a code names one record
create unique index if not exists "publicLinkCodes_code_idx" on public."publicLinkCodes" ((data->>'code'));
alter table public."publicLinkCodes" enable row level security;

insert into public.lf_rules (table_name, allowed_keys) values ('publicLinkCodes', '{}')
on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."publicLinkCodes";
create trigger lf_guard before insert or update or delete on public."publicLinkCodes"
  for each row execute function public.lf_guard();

-- no browser read policy and no browser table privilege
revoke all on public."publicLinkCodes" from public, anon, authenticated, lf_sandbox;
grant select, insert, update, delete on public."publicLinkCodes" to service_role;

drop policy if exists two_step_login on public."publicLinkCodes";
create policy two_step_login on public."publicLinkCodes" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- a blank overlay for schema parity; lf_sandbox cannot select the live table, so drafts never write it
do $$
begin
  if to_regclass('sandbox."publicLinkCodes"') is null then
    call sandbox.install_overlay('publicLinkCodes');
  end if;
end $$;
