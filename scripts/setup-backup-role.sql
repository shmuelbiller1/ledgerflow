-- Run once in the SOURCE Supabase database with a postgres/supabase_admin connection.
-- This file contains no password. Pass the new password as a psql variable, for
-- example: psql "$BACKUP_ADMIN_DATABASE_URL" -v backup_password="$NEW_PASSWORD" -f scripts/setup-backup-role.sql
-- Never put the password in this file, a workflow, a log, or a chat message.
\set ON_ERROR_STOP on

select 'create role ledgerflow_backup login bypassrls'
where not exists (select from pg_roles where rolname = 'ledgerflow_backup') \gexec

-- Supabase Postgres 17 lets only a superuser write SUPERUSER/NOSUPERUSER; the defaults are already off.
alter role ledgerflow_backup with login bypassrls password :'backup_password';

-- pg_read_all_data supplies SELECT on tables/views/sequences and USAGE on
-- schemas across current and future objects. BYPASSRLS is required because a normal workspace RLS policy must not
-- hide auth.users, other workspaces, assistant rows, or Storage metadata from
-- the backup. The role has no CREATEDB, CREATEROLE, or superuser privilege.
grant pg_read_all_data to ledgerflow_backup;

-- Do not rely on PUBLIC grants for write access. The backup job also checks
-- INSERT/UPDATE/DELETE/TRUNCATE privileges on every ordinary table and fails.
revoke all on schema public from ledgerflow_backup;
grant usage on schema public to ledgerflow_backup;

do $backup_role$
declare
  target record;
begin
  for target in
    select n.nspname, c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p')
      and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  loop
    execute format(
      'revoke insert, update, delete, truncate, references, trigger on %I.%I from ledgerflow_backup',
      target.nspname, target.relname
    );
  end loop;
end
$backup_role$;

-- Expected result: one row with the role attributes and pg_read_all_data
-- membership. The nightly job repeats the privilege checks before dumping.
select rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
       pg_has_role(rolname, 'pg_read_all_data', 'member') as has_read_all_data
from pg_roles where rolname = 'ledgerflow_backup';
