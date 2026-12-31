-- Remove browser write and truncate privileges that are not backed by a browser policy.
--
-- Supabase gives new public tables broad grants to anon and authenticated; the original schema
-- granted select/insert/update/delete to authenticated for every table. Tables that are written
-- only by the server have no permissive insert/update/delete policy, so RLS refuses those writes,
-- but the leftover grants stay visible and TRUNCATE is not governed by RLS at all. This migration
-- keeps only the privileges a browser policy allows:
--   * anon and PUBLIC lose every write, truncate, references and trigger privilege;
--   * authenticated loses TRUNCATE, REFERENCES and TRIGGER on every table, and loses INSERT,
--     UPDATE or DELETE on each table where no permissive policy for that command exists.
-- Server connections use a privileged role and are not affected.

do $$
declare
  t record;
  has_insert boolean;
  has_update boolean;
  has_delete boolean;
begin
  for t in
    select c.oid, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
  loop
    execute format('revoke truncate, references, trigger, insert, update, delete on public.%I from public, anon', t.relname);
    execute format('revoke truncate, references, trigger on public.%I from authenticated', t.relname);

    select exists (
      select 1 from pg_policies p
       where p.schemaname = 'public' and p.tablename = t.relname
         and p.permissive = 'PERMISSIVE'
         and p.cmd in ('INSERT', 'ALL')
         and (p.roles && array['authenticated', 'public']::name[])
    ) into has_insert;
    select exists (
      select 1 from pg_policies p
       where p.schemaname = 'public' and p.tablename = t.relname
         and p.permissive = 'PERMISSIVE'
         and p.cmd in ('UPDATE', 'ALL')
         and (p.roles && array['authenticated', 'public']::name[])
    ) into has_update;
    select exists (
      select 1 from pg_policies p
       where p.schemaname = 'public' and p.tablename = t.relname
         and p.permissive = 'PERMISSIVE'
         and p.cmd in ('DELETE', 'ALL')
         and (p.roles && array['authenticated', 'public']::name[])
    ) into has_delete;

    if not has_insert then
      execute format('revoke insert on public.%I from authenticated', t.relname);
    end if;
    if not has_update then
      execute format('revoke update on public.%I from authenticated', t.relname);
    end if;
    if not has_delete then
      execute format('revoke delete on public.%I from authenticated', t.relname);
    end if;
  end loop;
end $$;

-- These trigger functions are invoked only by their table triggers, never directly as SQL.
-- Revoke direct EXECUTE from API roles the same way 20261229040000 did for the other triggers.
revoke execute on function public.lf_flo_access_log_immutable() from public, anon, authenticated;
revoke execute on function public.lf_documents_kind_guard() from public, anon, authenticated;
revoke execute on function public.lf_asset_accounting_guard() from public, anon, authenticated;
