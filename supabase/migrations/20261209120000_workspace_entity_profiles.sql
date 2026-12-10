-- C-99: an entity's profile — legal name, tax ids, registered address and logo (`workspaces.entityProfiles`,
-- PLAN §10) — is saved only by the server command `savedlist.entityprofiles`, which validates the list and
-- writes the audit line. Like the other server-only workspace fields (20261027000000_server_fields_allowed.sql
-- and the facts in 20261203030000_workspace_fact_sources.sql), it is allowed, so a user's later save of the
-- workspace is not refused once the server has written it, and unchangeable by users. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['entityProfiles']
where table_name = 'workspaces'
  and not ('entityProfiles' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['entityProfiles']
where table_name = 'workspaces'
  and not ('entityProfiles' = any(coalesce(immutable_keys, '{}')));
