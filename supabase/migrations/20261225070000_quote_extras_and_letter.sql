-- CC-03: a quote's optional extras (`optionalLines`) and its letter (`coverLetter`). The row guard checks every field
-- of a record, so the fields must be known to it. Only the server saves estimates. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['optionalLines', 'coverLetter']
where table_name = 'estimates' and not (coalesce(allowed_keys, '{}') @> array['optionalLines', 'coverLetter']);

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['optionalLines', 'coverLetter']
where table_name = 'estimates' and not (coalesce(immutable_keys, '{}') @> array['optionalLines', 'coverLetter']);
