-- E18: Flo's recording switch and limits (`floRecording`) are the owner's choice, saved only by the server. The
-- row guard checks every field of a workspace, so the field must be known to it, and a browser may never change it.
-- Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['floRecording']
where table_name = 'workspaces' and not ('floRecording' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['floRecording']
where table_name = 'workspaces' and not ('floRecording' = any(coalesce(immutable_keys, '{}')));
