-- OPEN-442 follow-up: the row trigger protects future writes, but it cannot repair rows that
-- predate deployment. Stop the migration when any live or sandbox ledger contains a malformed
-- marker so accounting can review/reconcile those rows before the new guard is considered complete.
-- Do not coerce strings to true: projections intentionally recognize only JSON booleans as ghosts.
do $$
declare
  ledger_table text;
  malformed_count bigint;
begin
  foreach ledger_table in array array[
    'public.transactions',
    'public."journalEntries"',
    'sandbox.transactions',
    'sandbox."journalEntries"'
  ] loop
    execute format(
      'select count(*) from %s where data #> ''{metadata,isGhost}'' is not null and jsonb_typeof(data #> ''{metadata,isGhost}'') not in (''boolean'', ''null'')',
      ledger_table
    ) into malformed_count;
    if malformed_count > 0 then
      raise exception 'Cannot complete strict ghost metadata rollout: % contains % malformed metadata.isGhost value(s); review and reconcile these ledger rows before retrying', ledger_table, malformed_count;
    end if;
  end loop;
end;
$$;
