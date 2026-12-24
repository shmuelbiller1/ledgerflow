-- The account the value of moved stock passes through (`stockMovesAccountId`) is the owner's choice, saved only by the
-- server. The row guard checks every field of a workspace, so the field must be known to it, and a browser may never
-- change it. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['stockMovesAccountId']
where table_name = 'workspaces' and not ('stockMovesAccountId' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['stockMovesAccountId']
where table_name = 'workspaces' and not ('stockMovesAccountId' = any(coalesce(immutable_keys, '{}')));
