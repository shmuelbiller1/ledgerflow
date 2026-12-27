-- Which rollout kinds a workspace has turned on (`rolloutControls`) is the owner's choice, saved only by the server.
-- The row guard checks every field of a workspace, so the field must be known to it, and a browser may never change it.
-- Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['rolloutControls']
where table_name = 'workspaces' and not ('rolloutControls' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['rolloutControls']
where table_name = 'workspaces' and not ('rolloutControls' = any(coalesce(immutable_keys, '{}')));
