-- G-15: platform support tags a feedback ticket (bug, idea, billing…) through the server command
-- `support.tags`. The browser cannot write `supportTickets` at all (CMD-1 revoked it), but the rules keep
-- every field of the app's model listed: `tags` is allowed (so a document carrying it is never refused)
-- and immutable for users (only the server sets it). Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['tags']
where table_name = 'supportTickets'
  and not ('tags' = any(coalesce(allowed_keys, '{}')));

update public.lf_rules
set immutable_keys = coalesce(immutable_keys, '{}') || array['tags']
where table_name = 'supportTickets'
  and not ('tags' = any(coalesce(immutable_keys, '{}')));
