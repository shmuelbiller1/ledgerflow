-- OPEN-442: keep the matching live and sandbox trigger names identical. The sandbox catalog
-- security test requires every trigger that also runs in the overlay to have the same name,
-- event shape, and function OID in both schemas.
drop trigger if exists lf_sandbox_transaction_ghost_metadata_guard on sandbox.transactions;
create trigger lf_transaction_ghost_metadata_guard
  before insert or update on sandbox.transactions
  for each row execute function public.lf_validate_transaction_ghost_metadata();

drop trigger if exists lf_sandbox_journal_ghost_metadata_guard on sandbox."journalEntries";
create trigger lf_journal_ghost_metadata_guard
  before insert or update on sandbox."journalEntries"
  for each row execute function public.lf_validate_transaction_ghost_metadata();
