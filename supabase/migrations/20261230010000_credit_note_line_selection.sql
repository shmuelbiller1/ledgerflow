-- Credit note line choices and explicit credit lines are saved by the document command.
-- The client-side row guard must also accept them on existing credit notes.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['invoiceLineId', 'lines']
where table_name = 'creditNotes'
  and not (coalesce(allowed_keys, '{}') @> array['invoiceLineId', 'lines']);
