-- SF-21 (#1620): the books' amount that payment records and applied credits cleared on a document, rounded for each
-- part. Server-written; a browser may not change it, but the field must be allowed so later user saves still pass.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['settledByRecordsBaseCents'],
    immutable_keys = coalesce(immutable_keys, '{}') || array['settledByRecordsBaseCents']
where table_name = 'invoices' and not ('settledByRecordsBaseCents' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['settledByRecordsBaseCents'],
    immutable_keys = coalesce(immutable_keys, '{}') || array['settledByRecordsBaseCents']
where table_name = 'bills' and not ('settledByRecordsBaseCents' = any(coalesce(allowed_keys, '{}')));
