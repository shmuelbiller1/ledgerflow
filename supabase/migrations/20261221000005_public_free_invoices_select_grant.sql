-- Server-only parity for publicFreeInvoices (follow-up to 20261221000004; that migration has
-- already run, so it is not edited). Keep the table unreadable from browsers (RLS is enabled with
-- no permissive policy), but give authenticated the same SELECT grant as the other server-only
-- tables (platformGrants, sellerBillingRuns) so a browser probe gets zero rows instead of a
-- permission error. No browser write privilege is granted. Safe to run twice.

revoke insert, update, delete on public."publicFreeInvoices" from public, anon, authenticated;
grant select on public."publicFreeInvoices" to authenticated;
