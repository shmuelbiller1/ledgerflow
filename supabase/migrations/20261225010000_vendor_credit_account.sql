-- HARD-10: the expense or cost account a person chose for a vendor credit (`accountId`). The row guard checks every field
-- of a record, so the field must be known to it. Only the server saves vendor credits. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['accountId']
where table_name = 'vendorCredits' and not ('accountId' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['accountId']
where table_name = 'vendorCredits' and not ('accountId' = any(coalesce(immutable_keys, '{}')));
