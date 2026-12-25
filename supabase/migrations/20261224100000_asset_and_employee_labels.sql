-- The labels (branch, project...) an asset stands under and a person's pay is posted under (`dimensions`). The row
-- guard checks every field of a record, so the field must be known to it. Only the server saves it (an asset changes
-- branch by a move that posts it), so a browser may never change it. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['dimensions']
where table_name = 'assets' and not ('dimensions' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['dimensions']
where table_name = 'assets' and not ('dimensions' = any(coalesce(immutable_keys, '{}')));

update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['dimensions']
where table_name = 'fixedAssets' and not ('dimensions' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['dimensions']
where table_name = 'fixedAssets' and not ('dimensions' = any(coalesce(immutable_keys, '{}')));

update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['dimensions']
where table_name = 'employees' and not ('dimensions' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['dimensions']
where table_name = 'employees' and not ('dimensions' = any(coalesce(immutable_keys, '{}')));
