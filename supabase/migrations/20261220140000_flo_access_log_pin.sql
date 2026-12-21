-- FLO-Q (#1456) follow-up: pin the access log's guard function's search_path.
--
-- `lf_flo_access_log_immutable()` (20261220120000_flo_quality.sql) only raises, but every function in
-- this schema declares its search_path explicitly so a later `alter` cannot change what a name inside
-- it resolves to (SEC-13(l)). Replacing it here keeps the released migration untouched and its
-- checksum stable.
create or replace function public.lf_flo_access_log_immutable() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The Flo access log is append-only' using errcode = '42501';
end $$;

-- The trigger stays: replacing a function keeps the triggers that call it.
drop trigger if exists flo_access_log_immutable on public."floAccessLog";
create trigger flo_access_log_immutable before update or delete on public."floAccessLog"
  for each row execute function public.lf_flo_access_log_immutable();
