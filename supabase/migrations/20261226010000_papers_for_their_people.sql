-- `documents` also holds the hourly rates, everybody's hours and what a person follows. The Time page gives rates and other
-- people's hours to owners and accountants only, through the server; no screen reads these rows directly. Membership alone
-- therefore no longer reads them. Files, tasks, stages, links between entries and templates stay as they were.
-- The server's own connection and the restrictive two-step policy are unchanged.
drop policy if exists member_read on public.documents;
create policy member_read on public.documents for select to authenticated
  using ((select public.lf_is_platform_admin())
    or (public.lf_is_member(workspace_id) and coalesce(data->>'kind', '') not in ('timeRates', 'timeEntry', 'watch')));
