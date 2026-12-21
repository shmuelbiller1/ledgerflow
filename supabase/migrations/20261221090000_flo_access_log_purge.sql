-- FLO-Q (#1456) follow-up: let a completed workspace deletion take its access log with it.
--
-- The log is append-only for every writer — a member, an admin, the service role. The one exception is
-- the workspace purge: once the owner has scheduled a deletion and the cooling-off period has passed,
-- the purge deletes every table's rows for that workspace (src/constants/collections.ts,
-- WORKSPACE_PURGE_ORDER). Without this the purge would stop on `floAccessLog` with 42501, fail the job,
-- and leave the rest of the workspace's records behind — a retention bug dressed as a safety check.
--
-- `lf_flo_access_log_immutable()` was pinned in 20261220140000 only to give it an explicit search_path;
-- this replacement keeps that pin and adds the single permitted path. The trigger itself is unchanged.
create or replace function public.lf_flo_access_log_immutable() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (
      select 1 from public.workspaces w
       where w.id = old.data->>'workspaceId'
         and w.data->>'status' = 'pending_deletion'
         and coalesce(w.data->>'scheduledPurgeAt', '') <> ''
    ) then
      return old;
    end if;
  end if;
  raise exception 'The Flo access log is append-only' using errcode = '42501';
end $$;
