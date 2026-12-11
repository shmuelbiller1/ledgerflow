-- FLO-12 (#1298-2): live-read turns take the same durable execution claim as draft-capable
-- sandbox turns. A live turn has no sandbox, so its claim is scoped to the workspace and person
-- instead; the per-person turn key already stops one person reusing a turn id across sandbox and
-- live scopes, and across workspaces.
-- Idempotent: safe to reapply; guards preserve existing rows and constraints.
alter table assistant."turnExecutions" add column if not exists scope text not null default 'sandbox';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conrelid = 'assistant."turnExecutions"'::regclass
    and conname = 'turnExecutions_scope_values_check') then
    alter table assistant."turnExecutions" add constraint "turnExecutions_scope_values_check"
      check (scope in ('sandbox', 'live'));
  end if;
end $$;

alter table assistant."turnExecutions" alter column sandbox_id drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conrelid = 'assistant."turnExecutions"'::regclass
    and conname = 'turnExecutions_scope_check') then
    alter table assistant."turnExecutions" add constraint "turnExecutions_scope_check"
      check ((scope = 'sandbox' and sandbox_id is not null) or (scope = 'live' and sandbox_id is null));
  end if;
end $$;
