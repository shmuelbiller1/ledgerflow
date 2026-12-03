-- Flo answers survive a dropped connection (owner, 2 Dec 2026: "make sure Flo works even when not at the tab").
-- When a laptop sleeps or a phone locks while Flo is answering, the browser loses the connection but the
-- server still finishes the turn. The finished reply is kept here for one hour, for the person who asked
-- only, so the app can fetch it when they come back. This is a delivery buffer, not memory: it is written
-- whatever the memory setting, read by turn id, and deleted after an hour (and with account/workspace erasure).
-- Written and read only by the server's own role; PostgREST roles and the sandbox role get nothing.
create schema if not exists assistant;

create table if not exists assistant."turnResults" (
  workspace_id text not null,
  user_id text not null,
  turn_id text not null check (turn_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  reply jsonb not null check (pg_column_size(reply) <= 65536),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id, turn_id)
);
create index if not exists "turnResults_created" on assistant."turnResults" (created_at);

revoke all on assistant."turnResults" from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'lf_sandbox') then
    revoke all on assistant."turnResults" from lf_sandbox;
  end if;
end $$;
alter table assistant."turnResults" enable row level security;
