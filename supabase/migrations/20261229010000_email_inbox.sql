-- K-35: per-workspace email inbox (Resend receiving). Three server-only tables:
--   workspaceEmailAddresses — one receiving address per workspace (random local part, owner-managed)
--   emailConversations      — threads, grouped by Message-ID / In-Reply-To / References only
--   emailMessages           — inbound and outbound messages; its id is also the webhook claim (one delivery once)
--
-- Nothing here is readable or writable from the browser (lf_rules '{}', no grants): every read/write goes
-- through the server routes in src/areas/email/server/emailInboxRoutes.ts, which check the workspace role
-- (owner/accountant/bookkeeper; viewers get nothing). Kept files (PDFs/pictures) are NOT stored here: they
-- go through `document.save` into the documents table, like Gmail receipts, and wait for a person there.
--
-- Retention: no auto-purge in this migration (owner decision pending, see docs/FOR_YOU.md). Rows live with
-- the workspace until the workspace is deleted. Safe to run twice.

create table if not exists public."workspaceEmailAddresses" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  local_part text generated always as (nullif(data->>'localPart', '')) stored,
  is_enabled boolean generated always as (coalesce((data->>'enabled')::boolean, false)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One address per workspace (the doc id is the workspace id, enforced by the server) and one workspace per
-- local part on a domain: the receiving route finds the workspace from the address alone.
create unique index if not exists "workspaceEmailAddresses_ws_uniq"
  on public."workspaceEmailAddresses" (workspace_id);
create unique index if not exists "workspaceEmailAddresses_local_uniq"
  on public."workspaceEmailAddresses" (local_part, (data->>'domain'))
  where local_part is not null;
create index if not exists "workspaceEmailAddresses_local_idx"
  on public."workspaceEmailAddresses" (local_part);

create table if not exists public."emailConversations" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "emailConversations_ws_recent_idx"
  on public."emailConversations" (workspace_id, (data->>'lastMessageAt') desc);

create table if not exists public."emailMessages" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  conversation_id text generated always as (nullif(data->>'conversationId', '')) stored,
  message_id_header text generated always as (nullif(data->>'messageIdHeader', '')) stored,
  received_at text generated always as (nullif(data->>'receivedAt', '')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A delivery is taken once: the id is derived from (workspace, provider email id) by the server, and this
-- index serves the header-id lookups that threading does inside one workspace only.
create index if not exists "emailMessages_ws_header_idx"
  on public."emailMessages" (workspace_id, message_id_header);
create index if not exists "emailMessages_ws_conversation_idx"
  on public."emailMessages" (workspace_id, conversation_id, received_at);
-- The per-address hourly flood limit counts a workspace's mail in the last hour on every delivery.
create index if not exists "emailMessages_ws_received_idx"
  on public."emailMessages" (workspace_id, received_at);

-- Server-written only. No browser grants, no permissive policy, no allowed keys for browser writes.
insert into public.lf_rules (table_name, allowed_keys) values
  ('workspaceEmailAddresses', '{}'),
  ('emailConversations', '{}'),
  ('emailMessages', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
declare
  t text;
begin
  foreach t in array array['workspaceEmailAddresses', 'emailConversations', 'emailMessages'] loop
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

-- Storage contract: every public document table needs an overlay copy and a sandbox_read view. None of the
-- inbox tables is in sandbox.has_live_book_read, so this grants no live read: the sandbox role sees only its
-- own empty drafts, and mail rows never enter an overlay. The assistant read-tool collections stay closed.
do $$
declare
  t text;
begin
  foreach t in array array['workspaceEmailAddresses', 'emailConversations', 'emailMessages'] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    else
      call sandbox.configure_overlay_reads(t);
    end if;
  end loop;
end $$;

comment on table public."workspaceEmailAddresses" is
  'K-35 per-workspace receiving address (random local part on the Resend inbound domain). Server only; owner manages it.';
comment on table public."emailConversations" is
  'K-35 email threads inside one workspace, grouped by Message-ID headers only. Server only; links to customer/vendor/invoice/bill live here.';
comment on table public."emailMessages" is
  'K-35 inbound/outbound mail plus the once-only webhook claim. Server only; HTML is stored sanitized, files live in documents via document.save.';
