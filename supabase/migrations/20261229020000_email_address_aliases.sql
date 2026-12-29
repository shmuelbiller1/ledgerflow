-- K-35 follow-up: retired receiving addresses stay reserved to their workspace.
--   workspaceEmailAliases — one row per address name a workspace has ever held (doc id = local part on
--   the single inbound domain); active while it is the live name, inactive once replaced. A replaced
--   name is never freed for another business: senders keep using a published address long after it was
--   replaced, and freeing it would quietly deliver that person's mail to whoever claimed the name next.
--
-- Same posture as 20261229010000_email_inbox.sql: server-only (lf_rules '{}', no grants), rows live with
-- the workspace until it is deleted. Safe to run twice.

create table if not exists public."workspaceEmailAliases" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  is_active boolean generated always as (coalesce((data->>'active')::boolean, false)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "workspaceEmailAliases_ws_idx"
  on public."workspaceEmailAliases" (workspace_id);

-- Server-written only. No browser grants, no permissive policy, no allowed keys for browser writes.
insert into public.lf_rules (table_name, allowed_keys) values
  ('workspaceEmailAliases', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['workspaceEmailAliases'] loop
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

-- Storage contract: every public document table needs an overlay copy and a sandbox_read view. This table
-- is in no live-book read set, so the sandbox role sees only its own empty drafts, like the inbox tables.
do $$
declare
  t text;
begin
  foreach t in array array['workspaceEmailAliases'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    else
      call sandbox.configure_overlay_reads(t);
    end if;
  end loop;
end $$;

comment on table public."workspaceEmailAliases" is
  'K-35 retired/live receiving-address names per workspace (doc id = local part). Server only; a replaced name stays reserved to its owner.';
