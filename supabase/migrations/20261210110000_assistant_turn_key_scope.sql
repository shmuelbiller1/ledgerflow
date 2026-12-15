-- One person's turn ID cannot be reused in another workspace. Different people remain isolated.
-- The per-workspace primary key is retained for scoped lookup and erasure.
-- Idempotent: safe to reapply without recreating the index or dropping claims.
create unique index if not exists "turnExecutions_person_key" on assistant."turnExecutions" (user_id, turn_id);
