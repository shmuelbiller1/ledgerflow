-- A durable execution claim is distinct from the one-hour answer delivery buffer.
-- Keep the marker for the life of the sandbox, even after its answer expires.
-- Idempotent: safe to reapply without dropping retained claims.
create table if not exists assistant."turnExecutions" (
  workspace_id text not null,
  user_id text not null,
  turn_id uuid not null,
  sandbox_id uuid not null references sandbox.sandboxes(id) on delete cascade,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  attempt_id uuid not null,
  state text not null default 'running' check (state in ('running', 'completed')),
  draft_count integer not null default 0 check (draft_count >= 0),
  response_status integer check (response_status between 200 and 599),
  reply jsonb check (pg_column_size(reply) <= 65536),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (workspace_id, user_id, turn_id),
  check ((state = 'running' and response_status is null and reply is null and completed_at is null)
      or (state = 'completed' and response_status is not null and completed_at is not null))
);
create index if not exists "turnExecutions_sandbox" on assistant."turnExecutions" (sandbox_id);
create index if not exists "turnExecutions_user" on assistant."turnExecutions" (user_id);
revoke all on assistant."turnExecutions" from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'lf_sandbox') then
    revoke all on assistant."turnExecutions" from lf_sandbox;
  end if;
end $$;
alter table assistant."turnExecutions" enable row level security;
