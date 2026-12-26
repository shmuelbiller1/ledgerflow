-- A label's value under another one follows the tax number, the facts and the document look of the one above it. The program
-- keeps who stands under whom, and the other names of a value, with the tax profiles (`taxProfiles.family`,
-- src/areas/accounting/domain/labelFamily.ts) and writes it with every save of a value, a profile, a fact or a look. This fills it in for books
-- that have such profiles already. No entry or document changes. Safe to run twice.
with recursive holders as (
  select distinct w.id as ws, split_part(k.key, ':', 1) as axis, substr(k.key, strpos(k.key, ':') + 1) as code
    from public.workspaces w
    cross join (values ('taxProfiles'), ('factSources'), ('brandingProfiles')) f(field)
    cross join lateral jsonb_object_keys(case when jsonb_typeof(w.data->f.field->'labels') = 'object' then w.data->f.field->'labels' else '{}'::jsonb end) k(key)
   where strpos(k.key, ':') > 1
), nodes as (
  select n.data->>'workspaceId' as ws, n.data->>'dimensionId' as axis, n.data->>'id' as code, nullif(n.data->>'parentId', '') as above, n.data
    from public."dimensionNodes" n
   where exists (select 1 from holders h where h.ws = n.data->>'workspaceId' and h.axis = n.data->>'dimensionId')
), members as (
  select ws, axis, code from holders
  union
  select n.ws, n.axis, n.code from nodes n join members m on m.ws = n.ws and m.axis = n.axis and m.code = n.above
), names as (
  select n.ws, n.axis, private.lf_spelled(v.name) as name, min(n.code) as code
    from nodes n
    cross join lateral (
      select n.data->>'description' as name
      union select x.value from jsonb_array_elements_text(case when jsonb_typeof(n.data->'aliases') = 'array' then n.data->'aliases' else '[]'::jsonb end) x) v
   where btrim(coalesce(v.name, '')) <> ''
   group by 1, 2, 3
  -- a name two values share means neither
  having count(distinct n.code) = 1
), said as (
  -- two codes that differ only in capitals each keep their own, under the code as it is written
  select n.ws, private.lf_spelled(n.axis) || case when n.alike > 1 then '=' || n.code else ':' || private.lf_spelled(n.code) end as key, n.above as value
    from (select x.*, count(*) over (partition by x.ws, x.axis, private.lf_spelled(x.code)) as alike from nodes x) n
    join members m using (ws, axis, code) where n.above is not null
  union all
  select s.ws, private.lf_spelled(s.axis) || ':' || s.name, s.code
    from names s join members m using (ws, axis, code)
   -- a value's own code comes before any name
   where not exists (select 1 from nodes o where o.ws = s.ws and o.axis = s.axis and private.lf_spelled(o.code) = s.name)
), families as (
  select ws, jsonb_object_agg(key, value) as family from said group by ws
)
update public.workspaces w
   set data = jsonb_set(w.data, '{taxProfiles}', (case when jsonb_typeof(w.data->'taxProfiles') = 'object' then w.data->'taxProfiles' else '{}'::jsonb end) || jsonb_build_object('family', f.family))
  from families f
 where w.id = f.ws and w.data->'taxProfiles'->'family' is distinct from f.family;
