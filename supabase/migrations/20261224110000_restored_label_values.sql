-- A label value is stored under "<books>_<label>_<code>" and says its code itself (data.id). Restoring a backup used to
-- store it under its bare code and lose data.id, so closing a company's month failed and saving the value again made a
-- second one. This puts such rows right; the restore itself is fixed in src/server/services/restoreRules.ts.
-- A row whose own place is taken (the value was saved again) only gets its code back. Nothing is deleted. Safe to run twice.
with bare as (
  select n.id, n.data->>'workspaceId' || '_' || (n.data->>'dimensionId') || '_' as home
  from public."dimensionNodes" n
  where coalesce(n.data->>'id', '') = '' and coalesce(n.data->>'dimensionId', '') <> '' and coalesce(n.data->>'workspaceId', '') <> ''
), named as (
  select id, home, case when starts_with(id, home) then substr(id, length(home) + 1) else id end as code from bare
)
update public."dimensionNodes" n
set id = case when exists (select 1 from public."dimensionNodes" o where o.id = named.home || named.code) then n.id else named.home || named.code end,
    data = n.data || jsonb_build_object('id', named.code)
from named
where n.id = named.id and named.code <> '';
