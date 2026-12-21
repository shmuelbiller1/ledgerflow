-- FLO-Q Phase 1 (#1456): link each drafted step to the turn attempt that wrote it.
--
-- The assistant turn already claims an attempt (`turnExecutions`); this column lets a step answer
-- "which answer drafted me?" without a join into the live schema. It is nullable because steps drafted
-- by an assistant token (not a claimed turn) have no attempt, and old rows keep working.
--
-- Nothing in the overlay is readable by a browser role; the same `scoped_steps` policy still applies.

alter table sandbox."sandboxSteps" add column if not exists attempt_id uuid;

create index if not exists sandbox_steps_attempt_idx
  on sandbox."sandboxSteps" (attempt_id) where attempt_id is not null;
