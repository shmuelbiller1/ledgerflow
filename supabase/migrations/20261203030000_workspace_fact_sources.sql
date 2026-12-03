-- C-56: the facts of the books and of label values (`workspaces.factSources`, PLAN §10) are saved only by the
-- server command `savedlist.facts`, which stamps who verified a fact and when. Like the other server-only
-- workspace fields (20261027000000_server_fields_allowed.sql), it is allowed, so a user's later save of the
-- workspace is not refused once the server has written it, and unchangeable by users. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['factSources']
where table_name = 'workspaces'
  and not ('factSources' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['factSources']
where table_name = 'workspaces'
  and not ('factSources' = any(coalesce(immutable_keys, '{}')));
