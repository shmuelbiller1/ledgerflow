-- #1335 review P1: platform-admin authority comes from CURRENT durable state, not the JWT.
--
-- `lf_is_platform_admin` previously trusted the admin bit of an unexpired token. The admin-role
-- service writes the authoritative directory (`admins/{uid}.isAdmin` plus `users.role`) and syncs
-- claims, but a demotion does not retroactively invalidate tokens already in flight — so a
-- removed administrator kept the RLS platform-admin bypass until their JWT expired.
--
-- The authority read therefore lives in a SECURITY DEFINER helper in `private` (the house
-- pattern: the definer bypasses RLS on the directory tables without the `admin_read` policy
-- recursing, and sec13l's ratchet keeps `public` free of non-trigger definer functions). The
-- public entry point stays a plain invoker wrapper, exactly as the row rules call it.

create or replace function private.lf_admin_authority() returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.lf_active_user()
     and (
       exists (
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
     )
$$;

grant execute on function private.lf_admin_authority() to authenticated, service_role;

create or replace function public.lf_is_platform_admin() returns boolean
language sql stable set search_path = ''
as $$
  select private.lf_admin_authority()
$$;

grant execute on function public.lf_is_platform_admin() to authenticated, service_role;
