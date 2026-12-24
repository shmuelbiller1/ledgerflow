-- Books that moved to another home currency (`movedTo`) and the books that continue them (`movedFrom`), #1319 ANY-8. Both are
-- written only by the server. The row guard checks every field of a workspace, so they must be known to it, and a browser may
-- never change them. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['movedTo']
where table_name = 'workspaces' and not ('movedTo' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['movedFrom']
where table_name = 'workspaces' and not ('movedFrom' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['movedTo']
where table_name = 'workspaces' and not ('movedTo' = any(coalesce(immutable_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['movedFrom']
where table_name = 'workspaces' and not ('movedFrom' = any(coalesce(immutable_keys, '{}')));
