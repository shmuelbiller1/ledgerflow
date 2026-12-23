-- Books can be for several kinds of business at once (`businessTypes`), chosen in the set-up screen and saved only by the
-- server. The row guard checks every field of a workspace, so the field must be known to it, and a browser may never
-- change it. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['businessTypes']
where table_name = 'workspaces' and not ('businessTypes' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['businessTypes']
where table_name = 'workspaces' and not ('businessTypes' = any(coalesce(immutable_keys, '{}')));
