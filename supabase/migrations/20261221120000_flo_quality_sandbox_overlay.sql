-- FLO-Q (#1456) follow-up: register the eight quality tables in the sandbox/sandbox_read contract.
--
-- Every public document table (a text `id` and a jsonb `data`) must have an overlay copy in `sandbox`
-- and a view in `sandbox_read`; `supabase/tests/rls.test.sql` enforces that for every such table and
-- fails on a forgotten registration. The FLO-Q tables from 20261220120000_flo_quality.sql were created
-- without one, so the rules job (and any sandbox read that touches them) failed.
--
-- The registration does not widen what a sandbox can see: none of these tables is in
-- `sandbox.has_live_book_read`, so `sandbox.configure_overlay_reads` (called by `install_overlay` here)
-- revokes SELECT from `lf_sandbox` and adds the restrictive `sandbox_no_live_read` policy. The sandbox
-- role can therefore read only its own drafts, which are empty: a customer's cleaned diagnostics stay
-- behind the emergency grant, exactly as before.
--
-- `floAccessLog` keeps its append-only trigger on the public table only. The trigger refuses every
-- delete, and a sandbox's cleanup is a cascading delete, so copying it onto the overlay would make
-- tearing a sandbox down fail. The overlay never receives an access-log row (the log is written by the
-- server to the public table), and `rls.test.sql` asserts that `lf_sandbox` cannot read the public one.
--
-- Safe to run twice: the overlay is installed only when it does not exist yet.
do $$
declare
  t text;
begin
  foreach t in array array[
    'floExecutions', 'floFeedback', 'floOpportunities', 'floAccessLog',
    'floEmergencyAccess', 'floRegressionCases', 'floProposalOutcomes', 'floPreferences'
  ] loop
    if to_regclass(format('sandbox.%I', t)) is null then
      call sandbox.install_overlay(t);
    else
      call sandbox.configure_overlay_reads(t);
    end if;
  end loop;
end $$;
