-- A company's own closed month (Path B, `worldPeriodLocks[code]`) holds however an entry names the company.
-- 20261221130000 compared the code letter for letter and read only the `dimensions` maps, so an entry that said the company's
-- name, another name or its code in small letters, or that shared a line with another company, went into the closed month.
-- The program has the same rule in src/lib/periodLock.ts (`worldsSaid`, `isLockOf`); keep the two in step. The names stand
-- with the lock (`names`, src/server/services/lockedCompanyNames.ts); this fills them in for months closed before today.
-- Nothing in the books changes. Safe to run twice.

-- One spelling for comparing: composed accents, small letters, no spaces around it.
create or replace function private.lf_spelled(p_value text) returns text
language sql immutable set search_path = ''
as $$ select lower(btrim(normalize(coalesce(p_value, ''), NFC))) $$;

-- What one record says for the axis: its map, else its older field, else a "label:value" tag; and what each share says.
create or replace function private.lf_worlds_said(p_record jsonb, p_axis text) returns text[]
language sql immutable set search_path = ''
as $$
  with rows as (
    select p_record as r
    union all
    select s.value from jsonb_array_elements(case when jsonb_typeof(p_record->'splitAllocations') = 'array' then p_record->'splitAllocations' else '[]'::jsonb end) s
  ), said as (
    select coalesce(
      case when btrim(coalesce(r->'dimensions'->>p_axis, '')) not in ('', 'Unassigned') then btrim(r->'dimensions'->>p_axis) end,
      case when btrim(coalesce(r->'dimensions'->>private.lf_spelled(p_axis), '')) not in ('', 'Unassigned') then btrim(r->'dimensions'->>private.lf_spelled(p_axis)) end,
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

create or replace function private.lf_row_world_values(p_row jsonb, p_ws jsonb) returns text[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_axis text;
  v_key text;
  v_elem jsonb;
  v_values text[];
begin
  if p_row is null or p_ws is null or jsonb_typeof(p_ws->'dimensions') is distinct from 'array' then
    return array[]::text[];
  end if;

  select d.elem->>'id' into v_axis
    from jsonb_array_elements(p_ws->'dimensions') as d(elem)
   where d.elem->'isWorld' = 'true'::jsonb
     and coalesce(d.elem->>'id', '') <> ''
   order by case when d.elem->>'id' = 'world' then 0 else 1 end
   limit 1;
  if v_axis is null then
    return array[]::text[];
  end if;

  v_values := private.lf_worlds_said(p_row, v_axis);
  foreach v_key in array array['lines', 'items', 'splits'] loop
    if jsonb_typeof(p_row->v_key) = 'array' then
      for v_elem in select e from jsonb_array_elements(p_row->v_key) as e loop
        v_values := v_values || private.lf_worlds_said(v_elem, v_axis);
      end loop;
    end if;
  end loop;

  return (select coalesce(array_agg(distinct x order by x), '{}'::text[]) from unnest(v_values) as x);
end $$;

-- Every lock whose code or one of whose names is this value; two values may share a name, and then both hold.
create or replace function private.lf_world_period_open(ws text, d text, world text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(bool_and(
    case
      when d is not null
           and coalesce(own->'lockException'->>'fromDate', '') <> ''
           and left(d, 10) >= own->'lockException'->>'fromDate'
           and left(d, 10) <= own->'lockException'->>'toDate' then true
      when coalesce(own->>'lockDate', '') <> ''
           and (d is null or left(d, 10) <= own->>'lockDate') then false
      when coalesce(own->>'softLockDate', '') <> ''
           and (d is null or left(d, 10) <= own->>'softLockDate')
        then coalesce(private.lf_ws_role(ws) in ('owner', 'accountant'), false)
      else true
    end), true)
    from public.workspaces w
    cross join lateral jsonb_each(case when jsonb_typeof(w.data->'worldPeriodLocks') = 'object' then w.data->'worldPeriodLocks' else '{}'::jsonb end) l(code, own)
   where w.id = ws and jsonb_typeof(own) = 'object'
     and (private.lf_spelled(l.code) = private.lf_spelled(world)
       or exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(own->'names') = 'array' then own->'names' else '[]'::jsonb end) n
                   where private.lf_spelled(n.value) = private.lf_spelled(world)))
$$;

revoke all on function private.lf_spelled(text) from public, anon, authenticated;
revoke all on function private.lf_worlds_said(jsonb, text) from public, anon, authenticated;
revoke all on function private.lf_row_world_values(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.lf_world_period_open(text, text, text) from public, anon, authenticated;

-- The names of companies with a closed month already, from the label's own values. A name that is another value's code is
-- that value's.
with axes as (
  select w.id as ws, w.data, (
    select d.elem->>'id' from jsonb_array_elements(case when jsonb_typeof(w.data->'dimensions') = 'array' then w.data->'dimensions' else '[]'::jsonb end) d(elem)
     where d.elem->'isWorld' = 'true'::jsonb and coalesce(d.elem->>'id', '') <> ''
     order by case when d.elem->>'id' = 'world' then 0 else 1 end limit 1) as axis
    from public.workspaces w
   where jsonb_typeof(w.data->'worldPeriodLocks') = 'object' and w.data->'worldPeriodLocks' <> '{}'::jsonb
), said as (
  select a.ws, n.data->>'id' as code, v.name
    from axes a
    join public."dimensionNodes" n on n.data->>'workspaceId' = a.ws and n.data->>'dimensionId' = a.axis
    cross join lateral (
      select n.data->>'id' as name union select n.data->>'description'
      union select x.value from jsonb_array_elements_text(case when jsonb_typeof(n.data->'aliases') = 'array' then n.data->'aliases' else '[]'::jsonb end) x) v
   where btrim(coalesce(v.name, '')) <> ''
), locks as (
  select a.ws, jsonb_object_agg(l.code, case when jsonb_typeof(l.own) <> 'object' then l.own else l.own || jsonb_build_object('names', coalesce((
      select jsonb_agg(distinct s.name) from said s
       where s.ws = a.ws and private.lf_spelled(s.name) <> private.lf_spelled(l.code)
         and s.code in (select m.code from said m where m.ws = a.ws and private.lf_spelled(m.name) = private.lf_spelled(l.code)
                         order by private.lf_spelled(m.code) = private.lf_spelled(l.code) desc limit 1)
         and not exists (select 1 from said o where o.ws = a.ws and o.code <> s.code and private.lf_spelled(o.code) = private.lf_spelled(s.name))
    ), '[]'::jsonb) || case when jsonb_typeof(l.own->'names') = 'array' then l.own->'names' else '[]'::jsonb end) end) as next
    from axes a cross join lateral jsonb_each(a.data->'worldPeriodLocks') l(code, own)
   group by a.ws
)
update public.workspaces w
   set data = jsonb_set(w.data, '{worldPeriodLocks}', locks.next)
  from locks
 where w.id = locks.ws
   and exists (select 1 from jsonb_each(w.data->'worldPeriodLocks') l(code, own) where jsonb_typeof(l.own) = 'object' and not l.own ? 'names');
