-- AI cost rule (owner, 27 Dec 2026; docs/design/AI-CREDITS.md, "Who sees the real cost"):
-- customers see AI credits only. The real provider cost and estimated cost stay in
-- public."billingLedgerTraces", written only by the server.
--
-- Members (owner, accountant, bookkeeper, viewer) could read every trace of their workspace
-- from the browser through the member_read policy, including data->'assistantTurn' cost fields.
-- This closes that read door: only platform administrators and the server can read the table.
-- Browser writes were already refused by lf_rules (empty allowlist), lf_guard and the missing
-- write policies; the table-level write grants are revoked too, so DELETE cannot succeed silently.
--
-- No browser code reads this table, and no realtime listener subscribes to it. The table is
-- removed from the Supabase realtime publication so trace rows are never streamed to browsers.
-- Safe to run twice.

drop policy if exists member_read on public."billingLedgerTraces";
drop policy if exists admin_read on public."billingLedgerTraces";

revoke insert, update, delete on public."billingLedgerTraces" from authenticated;

-- Uncapped platform-admin check, evaluated once per statement (same form as the other admin
-- policies after 20261211040000_rls_gate_once.sql). The server connects as its own database role
-- and keeps its full access.
create policy admin_read on public."billingLedgerTraces"
  for select to authenticated
  using ((select public.lf_is_platform_admin()));

do $$
begin
  if exists (
    select 1
      from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'billingLedgerTraces'
  ) then
    alter publication supabase_realtime drop table public."billingLedgerTraces";
  end if;
end $$;
