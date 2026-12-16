-- OPEN-442: the ledger trigger casts metadata.isGhost to boolean. PostgreSQL accepts strings
-- such as "true", "yes" and "1" in that cast, while the ledger projection only treats JSON
-- booleans as ghost markers. Reject non-boolean values at the database boundary so a malformed
-- string cannot bypass the posted-entry balance check or disagree with projections.
create or replace function public.lf_validate_transaction_ghost_metadata()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ghost jsonb;
begin
  ghost := new.data #> '{metadata,isGhost}';
  if ghost is not null
     and jsonb_typeof(ghost) not in ('boolean', 'null') then
    raise exception 'Transaction metadata.isGhost must be a JSON boolean';
  end if;
  return new;
end;
$$;

revoke execute on function public.lf_validate_transaction_ghost_metadata() from public, anon, authenticated;

drop trigger if exists lf_transaction_ghost_metadata_guard on public.transactions;
create trigger lf_transaction_ghost_metadata_guard
  before insert or update on public.transactions
  for each row execute function public.lf_validate_transaction_ghost_metadata();

drop trigger if exists lf_journal_ghost_metadata_guard on public."journalEntries";
create trigger lf_journal_ghost_metadata_guard
  before insert or update on public."journalEntries"
  for each row execute function public.lf_validate_transaction_ghost_metadata();

drop trigger if exists lf_sandbox_transaction_ghost_metadata_guard on sandbox.transactions;
create trigger lf_sandbox_transaction_ghost_metadata_guard
  before insert or update on sandbox.transactions
  for each row execute function public.lf_validate_transaction_ghost_metadata();

drop trigger if exists lf_sandbox_journal_ghost_metadata_guard on sandbox."journalEntries";
create trigger lf_sandbox_journal_ghost_metadata_guard
  before insert or update on sandbox."journalEntries"
  for each row execute function public.lf_validate_transaction_ghost_metadata();
