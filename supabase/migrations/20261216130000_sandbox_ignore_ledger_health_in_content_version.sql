-- OPEN-606: ledgerHealth is a server-maintained diagnostic summary, not a record read by a
-- reviewed assistant step. Its background refresh must not make every pending draft stale.
-- Keep hashing every other field so user/workspace changes still require a fresh review.
create or replace function sandbox.content_version(data jsonb) returns text
language sql immutable strict set search_path = '' as $$
  select encode(sha256(convert_to((data - 'ledgerHealth')::text, 'UTF8')), 'hex')
$$;
