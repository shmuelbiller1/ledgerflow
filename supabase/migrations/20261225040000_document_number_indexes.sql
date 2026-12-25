-- An automatic number looks whether a document already has it (typed by hand, or brought in from another program).
-- With these it reads that one number and not every document; so two companies that save at the same moment
-- do not get in each other's way.
create index if not exists invoices_ws_number_idx on public.invoices (workspace_id, (data->>'number'));
create index if not exists bills_ws_number_idx on public.bills (workspace_id, (data->>'number'));
create index if not exists estimates_ws_number_idx on public.estimates (workspace_id, (data->>'number'));
create index if not exists "creditNotes_ws_number_idx" on public."creditNotes" (workspace_id, (data->>'number'));
create index if not exists "vendorCredits_ws_number_idx" on public."vendorCredits" (workspace_id, (data->>'number'));
create index if not exists payments_ws_number_idx on public.payments (workspace_id, (data->>'number'));
