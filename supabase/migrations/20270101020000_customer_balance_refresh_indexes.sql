-- Indexes only: the stored customer balance refresh reads the rows that belong to one customer, not the whole
-- workspace. Each lookup below gets an index of its own; no row or amount is changed.
create index if not exists "payments_ws_customer_idx" on public."payments" (workspace_id, (data->>'customerId'));
create index if not exists "payments_ws_contact_idx" on public."payments" (workspace_id, (data->>'contactId'));
create index if not exists "creditNotes_ws_customer_idx" on public."creditNotes" (workspace_id, (data->>'customerId'));
create index if not exists "transactions_ws_metadata_customer_idx" on public."transactions" (workspace_id, (data->'metadata'->>'customerId'));
