-- RC-12: workspace audit rows can carry payroll changes. Only roles that can write the books may read them.
drop policy if exists member_read on public."auditLogs";
create policy member_read on public."auditLogs" for select to authenticated
  using (public.lf_can_write(workspace_id));
