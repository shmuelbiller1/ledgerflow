-- #1335 review AI#1 (perf blocker): evaluate the suspension gate ONCE per statement, not per row.
--
-- 20261211020000 wired `private.lf_active_user()` into lf_is_member, lf_ws_role,
-- lf_is_platform_admin and lf_mfa_ok. The first three are invoked from row policies, so the gate
-- ran several times per row (measured ~7x: 2.4s -> 18s for a 20k-row read). 80 of the 83 RLS
-- tables already carry the RESTRICTIVE `two_step_login` policy as `(select private.lf_mfa_ok())`,
-- which PostgreSQL evaluates once per statement (InitPlan) — and lf_mfa_ok keeps the gate, so
-- those tables lose no coverage. This migration therefore:
--
--   1. drops the per-row gate from lf_is_member, lf_ws_role and private.lf_admin_authority;
--   2. drops the per-row platform-admin lookup out of lf_is_member: every row policy that relied
--      on it now spells the admin check as an uncorrelated `(select public.lf_is_platform_admin())`
--      subquery, which the planner evaluates ONCE per query (InitPlan) — the current directory
--      role is still read on every statement, just not once per row;
--   3. gates the one definer RPC that decides authority through lf_ws_role (lf_period_open)
--      with `private.lf_active_user()` at its entry. lf_guard_special and
--      lf_guard_invoice_approval are TRIGGER functions: they only fire inside a write that the
--      row rules already accepted, and service_role (server) writes are trusted;
--   4. documents the three RLS tables with no two_step_login policy — lf_rules,
--      rateLimitEntries and recoveryCodes have NO policy for `authenticated` at all (their only
--      policies are TO lf_sandbox), so a signed-in — let alone suspended — subject reads zero
--      rows there, and the application touches them only as service_role.
--
-- CREATE OR REPLACE / drop+create policy, safe to run twice.

-- 1a. membership: identity + workspace role only. The admin union moved into the policies.
create or replace function public.lf_is_member(ws text) returns boolean
language sql stable set search_path = ''
as $function$
  select public.lf_uid() is not null
     and private.lf_ws_role(ws) is not null
$function$;

-- 1b. workspace role: no per-row gate (two_step_login answers it once per statement).
create or replace function private.lf_ws_role(ws text) returns text
language sql stable security definer set search_path = public
as $$
  select case
    when public.lf_uid() is null or w.id is null then null
    when w.data->>'uid' = public.lf_uid() then 'owner'
    when jsonb_typeof(w.data->'roles'->public.lf_uid()) = 'string' then w.data->'roles'->>public.lf_uid()
    when (w.data->'admins'->public.lf_uid()) = 'true'::jsonb then 'owner'
    else null
  end
  from (select 1) one
  left join public.workspaces w on w.id = ws
$$;

-- 1c. admin authority: directory read only. Policies call it wrapped in `(select …)` (InitPlan),
-- and suspension is enforced once per statement by two_step_login -> lf_mfa_ok -> lf_active_user.
create or replace function private.lf_admin_authority() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from public.admins a
     where a.id = public.lf_uid()
       and a.data->>'isAdmin' = 'true'
  )
  or exists (
    select 1
      from public.users u
     where u.id = public.lf_uid()
       and u.data->>'role' = 'admin'
  )
$$;

grant execute on function private.lf_admin_authority() to authenticated, service_role;

-- 2. Row policies: rewrite every expression that references lf_is_member / lf_is_platform_admin.
--    * each `lf_is_member(arg)` term becomes `((select public.lf_is_platform_admin()) or lf_is_member(arg))`
--      — exactly the access the old inlined admin clause gave, but as an uncorrelated subquery the
--      planner evaluates once per statement instead of the directory lookup once per row;
--    * any remaining direct `lf_is_platform_admin()` call is wrapped the same way.
--    Idempotent: already-wrapped subqueries are protected by a sentinel before rewriting.
do $$
declare
  pol record;
  q text;
  qc text;
begin
  for pol in
    select schemaname, tablename, policyname, cmd, roles, permissive, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and (coalesce(qual, '') ~ 'lf_is_member|lf_is_platform_admin'
            or coalesce(with_check, '') ~ 'lf_is_member|lf_is_platform_admin')
  loop
    q := pol.qual;
    qc := pol.with_check;

    -- pg_policies deparses stored quals: schema prefixes are dropped, subqueries render as
    -- `( SELECT f() AS f)` — every pattern below matches BOTH that form and the source form.
    if q is not null and q ~ 'lf_is_member' and q !~ '\( *SELECT (public\.)?lf_is_platform_admin|\( *select (public\.)?lf_is_platform_admin' then
      q := regexp_replace(q, 'lf_is_member\(((?:[^()]|\([^()]*\))*)\)',
        '((select public.lf_is_platform_admin()) or lf_is_member(\1))', 'g');
    end if;
    if qc is not null and qc ~ 'lf_is_member' and qc !~ '\( *SELECT (public\.)?lf_is_platform_admin|\( *select (public\.)?lf_is_platform_admin' then
      qc := regexp_replace(qc, 'lf_is_member\(((?:[^()]|\([^()]*\))*)\)',
        '((select public.lf_is_platform_admin()) or lf_is_member(\1))', 'g');
    end if;

    -- wrap bare admin calls, protecting anything already wrapped (both renderings)
    q := replace(q, '( SELECT lf_is_platform_admin() AS lf_is_platform_admin)', '__LF_ADMIN_OK__');
    q := replace(q, '(select public.lf_is_platform_admin())', '__LF_ADMIN_OK__');
    q := replace(q, 'public.lf_is_platform_admin()', '__LF_ADMIN_OK__');
    q := replace(q, 'lf_is_platform_admin()', '(select public.lf_is_platform_admin())');
    q := replace(q, '__LF_ADMIN_OK__', '(select public.lf_is_platform_admin())');
    qc := replace(qc, '( SELECT lf_is_platform_admin() AS lf_is_platform_admin)', '__LF_ADMIN_OK__');
    qc := replace(qc, '(select public.lf_is_platform_admin())', '__LF_ADMIN_OK__');
    qc := replace(qc, 'public.lf_is_platform_admin()', '__LF_ADMIN_OK__');
    qc := replace(qc, 'lf_is_platform_admin()', '(select public.lf_is_platform_admin())');
    qc := replace(qc, '__LF_ADMIN_OK__', '(select public.lf_is_platform_admin())');

    execute format('drop policy %I on public.%I', pol.policyname, pol.tablename);
    execute format(
      'create policy %I on public.%I for %s to %s %s %s %s',
      pol.policyname,
      pol.tablename,
      pol.cmd,
      (select string_agg(quote_ident(r), ', ') from unnest(pol.roles) r),
      case when pol.permissive = 'PERMISSIVE' then '' else 'as RESTRICTIVE' end,
      case when q is not null then 'using (' || q || ')' else '' end,
      case when qc is not null then 'with check (' || qc || ')' else '' end
    );
  end loop;
end $$;

-- 3. The one definer RPC that consults lf_ws_role: gate it once per call.
create or replace function public.lf_period_open(ws text, d text) returns boolean
language sql stable security definer set search_path to 'public'
as $function$
  select private.lf_active_user() and coalesce(
    (select case
              when d is not null
                   and coalesce(w.data->'lockException'->>'fromDate', '') <> ''
                   and left(d, 10) >= w.data->'lockException'->>'fromDate'
                   and left(d, 10) <= w.data->'lockException'->>'toDate' then true
              when coalesce(w.data->>'lockDate', '') <> ''
                   and (d is null or left(d, 10) <= w.data->>'lockDate') then false
              when coalesce(w.data->>'softLockDate', '') <> ''
                   and (d is null or left(d, 10) <= w.data->>'softLockDate')
                then coalesce(private.lf_ws_role(ws) in ('owner', 'accountant'), false)
              else true
            end
       from public.workspaces w where w.id = ws),
    true)
$function$;
