-- Which daily work a workspace has turned on (`scheduledWorkflows`) is the owner's choice, saved only by the server. The
-- row guard checks every field of a workspace, so the field must be known to it, and a browser may never change it.
-- Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['scheduledWorkflows']
where table_name = 'workspaces' and not ('scheduledWorkflows' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['scheduledWorkflows']
where table_name = 'workspaces' and not ('scheduledWorkflows' = any(coalesce(immutable_keys, '{}')));
