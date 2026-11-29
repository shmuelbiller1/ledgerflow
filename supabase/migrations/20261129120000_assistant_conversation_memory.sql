-- Issue #1067 steps 3–4: Flo's optional conversation memory (OFF by default). Per person AND workspace.
-- Original messages are kept in order, separate from any summary; compression never deletes them.
-- Written and read only by the server's own role; PostgREST roles and the sandbox role get nothing.
create schema if not exists assistant;
revoke all on schema assistant from public, anon, authenticated, service_role;

create table if not exists assistant."memorySettings" (
  workspace_id text not null,
  user_id text not null,
  enabled boolean not null default false,
  compress_after_days integer not null default 1 check (compress_after_days in (1, 7, 30)),
  budget_tokens integer not null default 16000 check (budget_tokens in (8000, 16000, 32000)),
  -- set when the person deletes their saved messages; a turn that started earlier saves nothing (Codex #1071)
  cleared_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table if not exists assistant."conversationMessages" (
  workspace_id text not null,
  user_id text not null,
  seq bigint not null check (seq > 0),
  role text not null check (role in ('user', 'assistant')),
  content text not null check (length(content) <= 20000),
  version integer not null default 1,
  provenance text not null default 'flo' check (length(provenance) <= 40),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id, seq)
);
create index if not exists "conversationMessages_created" on assistant."conversationMessages" (created_at);

do $$
declare t text;
begin
  foreach t in array array['memorySettings', 'conversationMessages'] loop
    execute format('revoke all on assistant.%I from public, anon, authenticated, service_role', t);
    if exists (select 1 from pg_roles where rolname = 'lf_sandbox') then
      execute format('revoke all on assistant.%I from lf_sandbox', t);
    end if;
    execute format('alter table assistant.%I enable row level security', t);
  end loop;
end $$;
