-- Search finds words inside lines, notes, addresses, phone numbers, tax numbers, OCR text and tasks.
-- Trigram GIN indexes on the document text make server search fast in large books (100,000 rows).
-- Safe to run twice. Applied locally in tests only; not run on any live database by this branch.
create extension if not exists pg_trgm;

create index if not exists "invoices_search_trgm" on public."invoices" using gin ((data::text) gin_trgm_ops);
create index if not exists "bills_search_trgm" on public."bills" using gin ((data::text) gin_trgm_ops);
create index if not exists "estimates_search_trgm" on public."estimates" using gin ((data::text) gin_trgm_ops);
create index if not exists "purchaseOrders_search_trgm" on public."purchaseOrders" using gin ((data::text) gin_trgm_ops);
create index if not exists "creditNotes_search_trgm" on public."creditNotes" using gin ((data::text) gin_trgm_ops);
create index if not exists "vendorCredits_search_trgm" on public."vendorCredits" using gin ((data::text) gin_trgm_ops);
create index if not exists "customers_search_trgm" on public."customers" using gin ((data::text) gin_trgm_ops);
create index if not exists "vendors_search_trgm" on public."vendors" using gin ((data::text) gin_trgm_ops);
create index if not exists "transactions_search_trgm" on public."transactions" using gin ((data::text) gin_trgm_ops);
create index if not exists "journalEntries_search_trgm" on public."journalEntries" using gin ((data::text) gin_trgm_ops);
create index if not exists "payments_search_trgm" on public."payments" using gin ((data::text) gin_trgm_ops);
create index if not exists "projects_search_trgm" on public."projects" using gin ((data::text) gin_trgm_ops);
create index if not exists "inventory_search_trgm" on public."inventory" using gin ((data::text) gin_trgm_ops);
create index if not exists "documents_search_trgm" on public."documents" using gin ((data::text) gin_trgm_ops);
create index if not exists "employees_search_trgm" on public."employees" using gin ((data::text) gin_trgm_ops);
create index if not exists "chartAccounts_search_trgm" on public."chartAccounts" using gin ((data::text) gin_trgm_ops);
create index if not exists "recurring_search_trgm" on public."recurring" using gin ((data::text) gin_trgm_ops);
