-- #1335 (review P1): suspension must hold at the DATABASE boundary. The browser database adapter
-- (src/lib/db/firestore.ts) talks to PostgREST directly, so an already-issued, unexpired JWT never
-- passes `verifyIdToken` — the row rules have to refuse it themselves. `lf_is_member` checked
-- identity and membership and `private.lf_mfa_ok` accepted any AAL2 session; neither looked at the
-- auth ban, the profile's `accountStatus` or the session the token was issued for, so a
-- successfully suspended person could keep downloading financial records until their JWT expired.
--
-- One shared gate, `private.lf_active_user`, mirrors exactly what `verifyIdToken` already refuses
-- (supabaseAuth.ts): a missing/deleted auth row, `banned_until` in the future, a profile with
-- `accountStatus = 'suspended'`, and — when the token carries a `session_id` claim — a session row
-- that no longer exists. Subjects that are not auth ids (synthetic/test claims without an auth
-- row) keep the membership rules as their only gate, as before.
--
-- The four helpers below are re-issued with the gate wired in; every definition is the current one
-- plus `private.lf_active_user()`. CREATE OR REPLACE, safe to run twice. Any FUTURE migration that
-- re-creates one of these four must keep the gate.

create or replace function private.lf_active_user() returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when public.lf_uid() is null then true
    -- not an auth id: nothing to enforce here (synthetic subjects keep membership as the gate)
    when public.lf_uid() !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then true
    else exists (
      select 1
      from auth.users u
      -- the uuid cast sits inside a CASE (same pattern as private.lf_mfa_ok): a non-uuid subject
      -- must become NULL, never an error, even where the planner hoists the expression out of the
      -- CASE arm it belongs to
      where u.id = (case when public.lf_uid() ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         then public.lf_uid() end)::uuid
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= now())
        and not exists (
          select 1 from public.users p
          where p.id = public.lf_uid() and p.data->>'accountStatus' = 'suspended')
        -- a token issued for a session that was revoked (suspension deletes the rows) dies with it,
        -- the same rule verifyIdToken applies to the API (auth/session-revoked)
        and (public.lf_claims()->>'session_id' is null
             or exists (
               select 1 from auth.sessions s
               where s.id = (case when public.lf_claims()->>'session_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                  then public.lf_claims()->>'session_id' end)::uuid
                 and s.user_id = u.id))
    )
  end
$$;

create or replace function public.lf_is_member(ws text) returns boolean
language sql stable set search_path = ''
as $function$
  select public.lf_uid() is not null
     and private.lf_active_user()
     and (public.lf_is_platform_admin() or private.lf_ws_role(ws) is not null)
$function$;

create or replace function private.lf_ws_role(ws text) returns text
language sql stable security definer set search_path = public
as $$
  select case
    when public.lf_uid() is null or w.id is null then null
    when not private.lf_active_user() then null
    when w.data->>'uid' = public.lf_uid() then 'owner'
    when jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string' then w.data->'roles'->>public.lf_uid()
    when (w.data->'admins'->public.lf_uid()) = 'true'::jsonb then 'owner'
    else null
  end
  from (select 1) one
  left join public.workspaces w on w.id = ws
$$;

create or replace function public.lf_is_platform_admin() returns boolean
language sql stable set search_path = ''
as $$
  select private.lf_active_user()
     and (coalesce((public.lf_claims()->'app_metadata'->>'admin')::boolean, false)
          or coalesce(public.lf_claims()->'app_metadata'->>'role', '') = 'admin')
$$;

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
        and (w.data->>'uid' = public.lf_uid()
             or jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string'
             or (w.data->'admins'->public.lf_uid()) = 'true'::jsonb
             or coalesce(w.data->'members', '[]'::jsonb) ? public.lf_uid()))
  end
$$;

-- Signed-in users evaluate the row rules themselves, so they need EXECUTE on the new gate the
-- same way they already have it on the helpers it joins (schema `private` stays hidden from the
-- API; this only mirrors 20260924200000's grant).
grant execute on function private.lf_active_user() to authenticated, service_role;
