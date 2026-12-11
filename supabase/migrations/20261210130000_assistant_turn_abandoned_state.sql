-- FLO-12: bound interrupted live-read claims without permitting re-execution.
-- An interrupted live claim (state='running', never completed because the request was dropped) would
-- otherwise linger as 'running' indefinitely. Housekeeping now abandons such a claim after a window so
-- it does not linger as a live 'running' record. The row is RETAINED (not deleted) so its
-- (workspace_id, user_id, turn_id) key still blocks a late retry from re-running the model: an
-- abandoned claim is refused as expired, never re-executed. Idempotent: safe to reapply.
alter table assistant."turnExecutions" add column if not exists abandoned_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'assistant."turnExecutions"'::regclass
    and conname = 'turnExecutions_state_check'
    and pg_get_constraintdef(oid) like '%abandoned%') then
    alter table assistant."turnExecutions" drop constraint if exists "turnExecutions_state_check";
    alter table assistant."turnExecutions" add constraint "turnExecutions_state_check"
      check (state in ('running', 'completed', 'abandoned'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'assistant."turnExecutions"'::regclass
    and conname = 'turnExecutions_check'
    and pg_get_constraintdef(oid) like '%abandoned%') then
    alter table assistant."turnExecutions" drop constraint if exists "turnExecutions_check";
    alter table assistant."turnExecutions" add constraint "turnExecutions_check"
      check ((state = 'running' and response_status is null and reply is null and completed_at is null and abandoned_at is null)
        or (state = 'completed' and response_status is not null and completed_at is not null and abandoned_at is null)
        or (state = 'abandoned' and response_status is null and reply is null and completed_at is null and abandoned_at is not null));
  end if;
end $$;
