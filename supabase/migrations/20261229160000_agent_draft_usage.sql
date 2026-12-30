-- TB-18 (#2086): the draft allowance of a set of books.
--
-- The owner's numbers (AI #2086, 29 Dec) are per workspace, not per connection: two apps consenting to one set of
-- books share the same 500 drafts a day, the same 60 a minute, and the same 200 drafts waiting for a person. The
-- counters therefore live in one row per workspace — agentDraftUsage/<workspaceId> — holding the UTC day and minute
-- they belong to, how many drafts each has spent, and the day the one-time first-import allowance was used for
-- (higher, never unlimited: once that day is over the allowance is spent for good).
--
-- The row is written only inside the save of the draft it counts, so two drafts holding the last place cannot both
-- pass. Server-only: no browser role gets a privilege or a policy, and the lf_rules row allows no client keys —
-- a person sees the allowance through the connection's own screens, which read it on the server.
--
-- Safe to run twice.

create table if not exists public."agentDraftUsage" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  day text generated always as (data->>'day') stored,
  minute text generated always as (data->>'minute') stored,
  first_import_day text generated always as (data->>'firstImportDay') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "agentDraftUsage_ws_idx"
  on public."agentDraftUsage" (workspace_id);
create index if not exists "agentDraftUsage_ws_minute_idx"
  on public."agentDraftUsage" (workspace_id, minute);

-- Server-written only. No browser grants, no permissive policy, no allowed keys for browser writes.
insert into public.lf_rules (table_name, allowed_keys)
  values ('agentDraftUsage', '{}')
  on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

alter table public."agentDraftUsage" enable row level security;

drop trigger if exists lf_guard on public."agentDraftUsage";
create trigger lf_guard before insert or update or delete on public."agentDraftUsage"
  for each row execute function public.lf_guard();

revoke all on public."agentDraftUsage" from public, anon, authenticated, service_role;

drop policy if exists two_step_login on public."agentDraftUsage";
create policy two_step_login on public."agentDraftUsage" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- Storage contract only: every public document table needs an overlay copy and a sandbox_read view. This table is not
-- in sandbox.has_live_book_read, so it grants no live read: a sandbox sees only its own empty rows.
do $$
begin
  if to_regclass('sandbox."agentDraftUsage"') is null then
    call sandbox.install_overlay('agentDraftUsage');
  end if;
end $$;

comment on table public."agentDraftUsage" is
  'TB-18 draft allowance per workspace: the drafts spent today and this minute, and the day the first-import allowance was used. Server only; never browser-readable.';
