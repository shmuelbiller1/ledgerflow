-- Keep browser/API membership and the row-level database boundary on the same workspace rule:
--   owner and explicit admins[uid] = true are owners;
--   an existing members array is authoritative (a listed member without a role is a viewer);
--   roles is only the legacy fallback when members is absent, not a stale-grant union.
-- The suspension gate and the once-per-statement RLS evaluation are intentionally unchanged.

create or replace function private.lf_ws_role(ws text) returns text
language sql stable security definer set search_path = public
as $$
  select case
    when public.lf_uid() is null or w.id is null then null
    when w.data->>'uid' = public.lf_uid() then 'owner'
    when (w.data->'admins'->public.lf_uid()) = 'true'::jsonb then 'owner'
    when jsonb_typeof(w.data->'members') = 'array' then
      case
        when w.data->'members' ? public.lf_uid() then
          case
            when jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string'
                 and coalesce(w.data->'roles'->>public.lf_uid(), '') <> ''
              then w.data->'roles'->>public.lf_uid()
            else 'viewer'
          end
        else null
      end
    when jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string'
         and coalesce(w.data->'roles'->>public.lf_uid(), '') <> ''
      then w.data->'roles'->>public.lf_uid()
    else null
  end
  from (select 1) one
  left join public.workspaces w on w.id = ws
$$;

-- lf_mfa_ok is the other direct consumer of workspace membership. Keep its existing active-user,
-- AAL, authenticator, and suspension checks, but use the same membership predicate as lf_ws_role.
create or replace function private.lf_mfa_ok() returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.lf_active_user() and case
    when coalesce(public.lf_claims()->>'aal', 'aal1') = 'aal2' then true
    else not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = (case when public.lf_uid() ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                              then public.lf_uid() end)::uuid
        and f.factor_type::text = 'totp'
        and f.status::text = 'verified')
    and not exists (
      select 1 from public.workspaces w
      where (w.data->>'requireTwoStep') = 'true'
        and (
          w.data->>'uid' = public.lf_uid()
          or (w.data->'admins'->public.lf_uid()) = 'true'::jsonb
          or case
            when jsonb_typeof(w.data->'members') = 'array'
              then w.data->'members' ? public.lf_uid()
            when jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string'
              then coalesce(w.data->'roles'->>public.lf_uid(), '') <> ''
            else false
          end
        ))
  end
$$;

grant execute on function private.lf_ws_role(text) to authenticated, service_role;
grant execute on function private.lf_mfa_ok() to authenticated, service_role;
