-- One person's turn ID cannot be reused in another workspace. Different people remain isolated.
-- The per-workspace primary key is retained for scoped lookup and erasure.
create unique index "turnExecutions_person_key" on assistant."turnExecutions" (user_id, turn_id);
