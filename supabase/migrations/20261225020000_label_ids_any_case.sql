-- A label's id counts however a record writes it: `Company` is `company` (#1671 BUG-25). The program puts the ids of an
-- entry's labels in small letters before every check and reads older records either way (`worldsSaid` in
-- src/lib/periodLock.ts). This is the database's copy of that rule, so a company's closed month also holds for a record that
-- says `Company`. Only the reading of the label's map changes; nothing in the books changes. Safe to run twice.
create or replace function private.lf_worlds_said(p_record jsonb, p_axis text) returns text[]
language sql immutable set search_path = ''
as $$
  with rows as (
    select p_record as r
    union all
    select s.value from jsonb_array_elements(case when jsonb_typeof(p_record->'splitAllocations') = 'array' then p_record->'splitAllocations' else '[]'::jsonb end) s
  ), said as (
    select coalesce(
      -- the id as the books' list has it, then in small letters, then written any other way
      (select btrim(d.value) from jsonb_each_text(case when jsonb_typeof(r->'dimensions') = 'object' then r->'dimensions' else '{}'::jsonb end) d(id, value)
        where private.lf_spelled(d.id) = private.lf_spelled(p_axis) and btrim(coalesce(d.value, '')) not in ('', 'Unassigned')
        order by d.id = p_axis desc, d.id = private.lf_spelled(p_axis) desc, d.id limit 1),
      case when private.lf_spelled(p_axis) in ('class', 'location', 'project', 'department') then coalesce(
        case when btrim(coalesce(r->>private.lf_spelled(p_axis), '')) not in ('', 'Unassigned') then btrim(r->>private.lf_spelled(p_axis)) end,
        case when btrim(coalesce(r->>(private.lf_spelled(p_axis) || 'Id'), '')) not in ('', 'Unassigned') then btrim(r->>(private.lf_spelled(p_axis) || 'Id')) end) end,
      (select btrim(substr(t.value, strpos(t.value, ':') + 1))
         from jsonb_array_elements_text(case when jsonb_typeof(r->'tags') = 'array' then r->'tags' else '[]'::jsonb end) with ordinality t(value, n)
        where strpos(t.value, ':') > 0 and private.lf_spelled(split_part(t.value, ':', 1)) = private.lf_spelled(p_axis)
        order by t.n limit 1)
    ) as world
    from rows where jsonb_typeof(r) = 'object'
  )
  select coalesce(array_agg(world), '{}'::text[]) from said where world is not null and world not in ('', 'Unassigned')
$$;

revoke all on function private.lf_worlds_said(jsonb, text) from public, anon, authenticated;
