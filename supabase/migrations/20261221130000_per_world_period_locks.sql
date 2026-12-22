-- #1319 / #1493 review: Path B per-world period locks in the browser guard.
--
-- `public.lf_period_open(ws, date)` keeps the whole-book rule (hard close, soft close by role,
-- partial unlock). A workspace can now also carry `worldPeriodLocks[world]`, each with the same
-- lockDate / softLockDate / lockException fields (src/lib/periodLock.ts `postingLock`).
-- `lf_guard` must apply both rules: the whole-book lock as before, then each world value that the
-- written row names on its header `dimensions` or on `lines`, `items` or `splits`.
-- Browser writes under a closed world are refused; another open world still posts.

-- The world value ids a row names for the workspace's world axis (empty when untagged / no axis).
create or replace function private.lf_row_world_values(p_row jsonb, p_ws jsonb) returns text[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_axis text;
  v_key text;
  v_list jsonb;
  v_elem jsonb;
  v_val text;
  v_values text[] := array[]::text[];
begin
  if p_row is null or p_ws is null or jsonb_typeof(p_ws->'dimensions') <> 'array' then
    return v_values;
  end if;

  select d.elem->>'id' into v_axis
    from jsonb_array_elements(p_ws->'dimensions') as d(elem)
   where d.elem->'isWorld' = 'true'::jsonb
     and coalesce(d.elem->>'id', '') <> ''
   order by case when d.elem->>'id' = 'world' then 0 else 1 end
   limit 1;
  if v_axis is null then
    return v_values;
  end if;

  v_val := btrim(coalesce(p_row->'dimensions'->>v_axis, ''));
  if v_val <> '' and v_val <> 'Unassigned' then
    v_values := array_append(v_values, v_val);
  end if;

  foreach v_key in array array['lines', 'items', 'splits'] loop
    v_list := p_row->v_key;
    if v_list is not null and jsonb_typeof(v_list) = 'array' then
      for v_elem in select e from jsonb_array_elements(v_list) as e loop
        v_val := btrim(coalesce(v_elem->'dimensions'->>v_axis, ''));
        if v_val <> '' and v_val <> 'Unassigned' then
          v_values := array_append(v_values, v_val);
        end if;
      end loop;
    end if;
  end loop;

  return (select coalesce(array_agg(distinct x order by x), '{}'::text[]) from unnest(v_values) as x);
end $$;

-- One world's own lock, with the same exception / hard / soft rules as lf_period_open.
create or replace function private.lf_world_period_open(ws text, d text, world text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select case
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
            end
       from public.workspaces w
       cross join lateral (select w.data->'worldPeriodLocks'->world as own) x
      where w.id = ws and jsonb_typeof(x.own) = 'object'),
    true)
$$;

-- Whole-book rule first (keeps the existing behavior), then every world value on the row.
create or replace function private.lf_period_open_row(ws text, d text, p_row jsonb) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(public.lf_period_open(ws, d), true)
     and not exists (
       select 1
         from unnest(private.lf_row_world_values(
                p_row,
                (select w.data from public.workspaces w where w.id = ws)
              )) as world
        where not private.lf_world_period_open(ws, d, world)
     )
$$;

-- Same guard trigger as 20260924190000_init.sql, with world-aware dated checks.
create or replace function public.lf_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  r public.lf_rules;
  k text;
  newd jsonb;
  oldd jsonb;
  ws text;
begin
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  if not public.lf_is_client() then
    return coalesce(new, old);
  end if;

  -- Browser-created ids follow the old isValidId rule (firestore.rules).
  if tg_op = 'INSERT' and (char_length(new.id) >= 128 or new.id ~ '[[:space:][:cntrl:]]') then
    raise exception 'Invalid document id' using errcode = '42501';
  end if;

  select * into r from public.lf_rules where table_name = tg_table_name;
  if not found then
    raise exception 'No access rules for %', tg_table_name using errcode = '42501';
  end if;

  if tg_op in ('INSERT', 'UPDATE') then newd := new.data; end if;
  if tg_op in ('UPDATE', 'DELETE') then oldd := old.data; end if;

  if newd is not null then
    if r.allowed_keys is not null then
      for k in select jsonb_object_keys(newd) loop
        if not (k = any (r.allowed_keys)) then
          raise exception 'Field "%" is not allowed on %', k, tg_table_name using errcode = '42501';
        end if;
      end loop;
    end if;
    if r.max_keys is not null and (select count(*) from jsonb_object_keys(newd)) >= r.max_keys then
      raise exception 'Too many fields on %', tg_table_name using errcode = '42501';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    foreach k in array r.immutable_keys loop
      if (oldd->k) is distinct from (newd->k) then
        raise exception 'Field "%" cannot be changed', k using errcode = '42501';
      end if;
    end loop;
  end if;

  if r.dated then
    ws := coalesce(newd->>'workspaceId', oldd->>'workspaceId');
    if tg_op = 'INSERT' then
      if (r.date_required or newd ? 'date') and not private.lf_period_open_row(ws, newd->>'date', newd) then
        raise exception 'This period is locked' using errcode = '42501';
      end if;
    elsif tg_op = 'UPDATE' then
      if (r.date_required or oldd ? 'date') and not private.lf_period_open_row(ws, oldd->>'date', oldd) then
        raise exception 'This period is locked' using errcode = '42501';
      end if;
      if newd ? 'date' and not private.lf_period_open_row(ws, newd->>'date', newd) then
        raise exception 'This period is locked' using errcode = '42501';
      end if;
    else
      if oldd ? 'date' and not private.lf_period_open_row(ws, oldd->>'date', oldd) then
        raise exception 'This period is locked' using errcode = '42501';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' and r.delete_draft_only
     and coalesce(oldd->>'status', 'draft') <> 'draft' then
    raise exception 'Only drafts can be deleted; void it instead' using errcode = '42501';
  end if;

  return coalesce(new, old);
end $$;

-- The helpers run inside the SECURITY DEFINER guard trigger only; browser roles never call them.
revoke all on function private.lf_row_world_values(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.lf_world_period_open(text, text, text) from public, anon, authenticated;
revoke all on function private.lf_period_open_row(text, text, jsonb) from public, anon, authenticated;
