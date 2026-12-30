-- Search finds a small, rolled-up text of the fields that MAY be searched. The file contents
-- (documents.fileUrl, image/file data and other base64 blobs) are never part of it: they can be
-- megabytes and must not be indexed again on every save.
--
-- The text is a stored generated column, so it stays in step with every save and needs no trigger.
-- Trigram GIN indexes on that column replace the 17 indexes over data::text.
--
-- Running this on a live database:
--   1. Apply this file once as an ordinary database owner. No superuser is needed and no system
--      function is changed. Each ALTER TABLE ... ADD COLUMN ... GENERATED ... STORED below is NOT
--      a short metadata statement: PostgreSQL writes the whole table again and holds an ACCESS
--      EXCLUSIVE lock for the whole rewrite. Measured: 40 documents of 7 MB each took about
--      13 seconds, and the documents table was locked that whole time. Run it in a quiet window.
--      After the column is in place, saving a 7 MB file went from about 0.19 seconds to about
--      0.25 seconds (measured).
--   2. The index statements below are ordinary CREATE INDEX statements for test databases. On a
--      live database create them one at a time OUTSIDE a transaction so reads and writes continue:
--        psql "$DATABASE_URL" -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "invoices_search_text_trgm" ON public."invoices" USING gin (search_text gin_trgm_ops);'
--      (repeat for every table named below; do not wrap these in BEGIN/COMMIT).
--
-- Row level security adds a security barrier that only lets leakproof operators reach an index.
-- We do not mark pg_catalog.textlike leakproof: that needs a superuser and would change a system
-- function for the whole database. Instead the server uses two steps: it first finds candidate
-- ids with these trigram indexes (the ids are never shown, logged or counted), then reads those
-- ids as the signed-in person with the database's own rules, and matches only on what comes back.
-- The migration was applied locally in tests only; it has not been run on any live database.

create extension if not exists pg_trgm;

-- Every collection has an explicit allowlist of searchable paths. A field absent here is not
-- searched; a new field or table stays out until it is reviewed and added here and in searchFields.ts.
create or replace function public.lf_search_paths(p_collection text) returns text[]
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  doc text[] := array[
    'number', 'invoiceNumber', 'billNumber', 'poNumber', 'customerName', 'vendorName', 'contactName', 'payee',
    'name', 'title', 'description', 'memo', 'notes', 'note', 'reference', 'status', 'currency', 'date',
    'issueDate', 'dueDate', 'expectedDate', 'expectedDeliveryDate', 'paidAt', 'paymentDate', 'receivedDate',
    'deliveryDate', 'createdAt', 'updatedAt', 'tags', 'email', 'phone', 'address', 'terms', 'paymentTerms',
    'website', 'reason', 'type', 'method', 'category', 'code', 'accountCode', 'sku', 'unit', 'amountText',
    'ocrText', 'metadata.ocrText', 'metadata.taxId', 'metadata.taxNumber', 'metadata.vatNumber', 'metadata.ein',
    'metadata.businessNumber', 'metadata.memo', 'metadata.note', 'metadata.notes'
  ]::text[];
  line_paths text[] := array[
    'items.description', 'items.name', 'items.sku', 'items.unit', 'items.unitLabel', 'items.notes', 'items.note', 'items.memo',
    'items.code', 'items.category', 'items.accountName', 'items.itemName', 'items.quantity', 'items.itemId',
    'lines.description', 'lines.name', 'lines.sku', 'lines.unit', 'lines.unitLabel', 'lines.notes', 'lines.note', 'lines.memo',
    'lines.code', 'lines.category', 'lines.accountName', 'lines.itemName', 'lines.quantity', 'lines.payee', 'lines.entityName'
  ]::text[];
  chosen text[];
begin
  if p_collection in ('invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits', 'journalEntries') then
    chosen := doc || line_paths;
  elsif p_collection = 'transactions' then
    chosen := doc || line_paths || array['accountName', 'entityName', 'lender', 'periodId']::text[];
  elsif p_collection = 'payments' then
    chosen := doc || array['accountName']::text[];
  elsif p_collection = 'projects' then
    chosen := doc || array['projectName', 'clientName']::text[];
  elsif p_collection = 'inventory' then
    chosen := doc || array['itemName', 'unitLabel', 'barcode', 'location', 'supplierName']::text[];
  elsif p_collection = 'chartAccounts' then
    chosen := doc || array['subtype', 'taxCategory', 'classification', 'parentId']::text[];
  elsif p_collection = 'recurring' then
    chosen := doc || array['frequency', 'nextDate', 'endDate', 'startDate']::text[];
  elsif p_collection = 'documents' then
    chosen := doc || array['fileName', 'kind', 'record', 'record.type', 'record.label', 'record.id', 'assignee', 'createdBy', 'due']::text[];
  elsif p_collection = 'employees' then
    chosen := array[
      'name', 'email', 'role', 'payFrequency', 'status', 'department', 'state', 'lastPayDate', 'createdAt', 'updatedAt',
      'workerType', 'payType', 'timeUid', 'bankAccountType', 'ptoHoursPerYear', 'ptoOpeningHours',
      'ptoTaken.date', 'ptoTaken.hours', 'ocrText', 'metadata.ocrText',
      'salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents', 'deductions', 'bankRouting', 'bankAccount',
      'filingStatus', 'allowances', 'localTaxCode', 'dimensions'
    ]::text[];
  elsif p_collection = 'customers' then
    chosen := array[
      'name', 'email', 'phone', 'status', 'pipelineStage', 'customerSegment', 'tags', 'address', 'currency',
      'deliveryMethod', 'linkedVendorId', 'groupId', 'noReminders', 'noStatements', 'importBatchId', 'createdAt', 'updatedAt',
      'taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber',
      'contacts.name', 'contacts.email', 'contacts.phone', 'contacts.role',
      'ocrText', 'metadata.ocrText', 'metadata.taxId', 'metadata.taxNumber', 'metadata.vatNumber', 'metadata.ein',
      'metadata.businessNumber', 'metadata.memo', 'metadata.note', 'metadata.notes',
      'bankDetails'
    ]::text[];
  elsif p_collection = 'vendors' then
    chosen := array[
      'name', 'category', 'email', 'phone', 'billsExpected', 'type', 'status', 'pipelineStage', 'rating', 'tags',
      'address', 'currency', 'deliveryMethod', 'importBatchId', 'createdAt', 'updatedAt', 'paymentTerms', 'terms', 'website',
      'taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber',
      'contacts.name', 'contacts.email', 'contacts.phone', 'contacts.role',
      'ocrText', 'metadata.ocrText', 'metadata.taxId', 'metadata.taxNumber', 'metadata.vatNumber', 'metadata.ein',
      'metadata.businessNumber', 'metadata.memo', 'metadata.note', 'metadata.notes',
      'bankDetails'
    ]::text[];
  elsif p_collection = 'leads' then
    chosen := array['name', 'companyName', 'email', 'phone', 'taxNumber', 'source', 'notes', 'createdAt', 'updatedAt']::text[];
  elsif p_collection = 'deals' then
    chosen := array['title', 'currency', 'stage', 'lostReason', 'expectedCloseDate', 'closedAt', 'labels']::text[];
  else
    chosen := array[]::text[];
  end if;
  return array(select distinct unnest(chosen) as path order by 1);
end $$;

-- Lowercase, drop accents/Hebrew points and punctuation, as the TypeScript matcher does.
create or replace function public.lf_search_fold(p_text text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(
    regexp_replace(
      lower(translate(coalesce(p_text, ''), 'áàâäãåéèêëíìîïóòôöõúùûüñç', 'aaaaaaeeeeiiiiooooouuuunc')),
      E'[\u0591-\u05c7]', '', 'g'
    ),
    E'[^a-z0-9\u0590-\u05ff]+', ' ', 'g'
  ))
$$;

create or replace function public.lf_json_search_scalars(p_value jsonb, p_depth int) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  parts text[] := array[]::text[];
  elem_value jsonb;
  item record;
begin
  if p_value is null or jsonb_typeof(p_value) in ('null', 'boolean') then return ''; end if;
  if jsonb_typeof(p_value) = 'string' then return left(btrim(p_value #>> '{}'), 4000); end if;
  if jsonb_typeof(p_value) = 'number' then return left(p_value #>> '{}', 100); end if;
  if p_depth <= 0 then return ''; end if;
  if jsonb_typeof(p_value) = 'array' then
    for elem_value in select value from jsonb_array_elements(p_value) loop
      if jsonb_typeof(elem_value) in ('string', 'number') then
        parts := array_append(parts, public.lf_json_search_scalars(elem_value, p_depth - 1));
      elsif jsonb_typeof(elem_value) = 'object' and p_depth > 1 then
        parts := array_append(parts, public.lf_json_search_scalars(elem_value, p_depth - 1));
      end if;
    end loop;
  else
    for item in select key, value from jsonb_each(p_value) loop
      if item.key !~* '(secret|token|hash|password|passcode|otp|apikey|signature|fileurl|filedata|base64|storagepath|signedurl)' then
        parts := array_append(parts, public.lf_json_search_scalars(item.value, p_depth - 1));
      end if;
    end loop;
  end if;
  return array_to_string(parts, ' ');
end $$;

-- Major-unit amount text, only when the record names a real 3-letter currency (never a USD default).
create or replace function public.lf_search_amount(p_value jsonb, p_currency text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  digits int;
  major numeric;
  pattern text;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'number' then return ''; end if;
  if upper(btrim(coalesce(p_currency, ''))) !~ '^[A-Z]{3}$' then return ''; end if;
  digits := public.lf_currency_digits(p_currency);
  major := abs((p_value #>> '{}')::numeric) / power(10::numeric, digits);
  pattern := 'FM999,999,999,999,990' || case when digits > 0 then '.' || repeat('0', digits) else '' end;
  -- Also return a canonical three-decimal form without grouping, so the trigram index can find a
  -- typed amount in every locale: 45.00, 1,250.00, 1.250,00, yen amounts and Kuwaiti dinar amounts.
  return to_char(major, pattern) || ' ' || to_char(major, 'FM999999999999990.000');
end $$;

create or replace function public.lf_search_amounts(p_collection text, p_data jsonb) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  fields text[] := array[]::text[];
  line_fields text[] := array['amountCents', 'rateCents', 'unitPriceCents', 'totalCents', 'priceCents', 'valueCents']::text[];
  field text;
  arr text;
  line_elem jsonb;
  txt text;
  cur text := upper(btrim(coalesce(p_data->>'currency', '')));
  entry_total numeric;
  parts text[] := array[]::text[];
begin
  if cur = '' then return ''; end if;
  if p_collection in ('transactions', 'journalEntries') then
    -- The lines of an entry are always in the entry's own currency. Its total is the sum of the
    -- positive line amounts; totalAmountCents is only used when the entry has no lines at all.
    if jsonb_typeof(p_data -> 'lines') = 'array' and jsonb_array_length(p_data -> 'lines') > 0 then
      select coalesce(sum(case when jsonb_typeof(line_row.value -> 'amountCents') = 'number'
                                and (line_row.value ->> 'amountCents')::numeric > 0
                               then (line_row.value ->> 'amountCents')::numeric else 0 end), 0)
        into entry_total
        from jsonb_array_elements(p_data -> 'lines') as line_row(value);
      txt := public.lf_search_amount(to_jsonb(entry_total), cur);
    else
      txt := public.lf_search_amount(p_data -> 'totalAmountCents', cur);
    end if;
    if txt <> '' then parts := array_append(parts, txt); end if;
  else
    case p_collection
      when 'invoices', 'bills', 'estimates', 'purchaseOrders' then
        fields := array['amountCents', 'totalAmountCents', 'subtotalCents', 'taxAmountCents', 'balanceCents', 'amountDueCents']::text[];
      when 'creditNotes', 'vendorCredits' then
        fields := array['amountCents', 'remainingCents', 'subtotalCents', 'taxAmountCents', 'refundedCents']::text[];
      when 'payments' then fields := array['amountCents', 'totalAmountCents', 'appliedCents']::text[];
      when 'projects' then fields := array['budgetCents', 'actualCents', 'estimatedCents']::text[];
      when 'inventory' then fields := array['unitCostCents', 'priceCents', 'salePriceCents', 'purchasePriceCents']::text[];
      when 'customers' then fields := array['balanceCents', 'expectedRevenueCents']::text[];
      when 'vendors' then fields := array['balanceCents']::text[];
      when 'chartAccounts' then fields := array['balanceCents', 'openingBalanceCents']::text[];
      when 'recurring' then fields := array['amountCents', 'totalAmountCents']::text[];
      when 'employees' then fields := array['salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents']::text[];
      when 'deals' then fields := array['expectedAmountCents']::text[];
      else fields := array[]::text[];
    end case;
    foreach field in array fields loop
      txt := public.lf_search_amount(p_data -> field, cur);
      if txt <> '' then parts := array_append(parts, txt); end if;
    end loop;
  end if;
  if p_collection in ('invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits', 'journalEntries', 'transactions', 'payments') then
    foreach arr in array array['items', 'lines'] loop
      if jsonb_typeof(p_data -> arr) = 'array' then
        for line_elem in select value from jsonb_array_elements(p_data -> arr) loop
          if jsonb_typeof(line_elem) = 'object' then
            foreach field in array line_fields loop
              txt := public.lf_search_amount(line_elem -> field, cur);
              if txt <> '' then parts := array_append(parts, txt); end if;
            end loop;
          end if;
        end loop;
      end if;
    end loop;
  end if;
  return array_to_string(parts, ' ');
end $$;

create or replace function public.lf_search_text(p_collection text, p_data jsonb) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  paths text[];
  path text;
  dot int;
  key1 text;
  rest text;
  field_value jsonb;
  line_elem jsonb;
  digits text;
  txt text;
  parts text[] := array[]::text[];
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then return ''; end if;
  paths := public.lf_search_paths(p_collection);
  if paths is null or cardinality(paths) = 0 then return ''; end if;
  foreach path in array paths loop
    dot := strpos(path, '.');
    if dot = 0 then
      field_value := p_data -> path;
      txt := public.lf_json_search_scalars(field_value, 3);
      if txt <> '' then parts := array_append(parts, txt); end if;
      if path = 'phone' and jsonb_typeof(field_value) in ('string', 'number') then
        digits := regexp_replace(field_value #>> '{}', '[^0-9]', '', 'g');
        if digits <> '' then parts := array_append(parts, digits); end if;
      end if;
    else
      key1 := left(path, dot - 1);
      rest := substr(path, dot + 1);
      field_value := p_data -> key1;
      if jsonb_typeof(field_value) = 'array' then
        for line_elem in select arr.value from jsonb_array_elements(field_value) as arr(value) loop
          if jsonb_typeof(line_elem) = 'object' then
            txt := public.lf_json_search_scalars(line_elem -> rest, 1);
            if txt <> '' then parts := array_append(parts, txt); end if;
            if path = 'contacts.phone' and jsonb_typeof(line_elem -> rest) in ('string', 'number') then
              digits := regexp_replace(line_elem ->> rest, '[^0-9]', '', 'g');
              if digits <> '' then parts := array_append(parts, digits); end if;
            end if;
          end if;
        end loop;
      elsif jsonb_typeof(field_value) = 'object' then
        txt := public.lf_json_search_scalars(field_value -> rest, 3);
        if txt <> '' then parts := array_append(parts, txt); end if;
        if path = 'contacts.phone' and jsonb_typeof(field_value -> rest) in ('string', 'number') then
          digits := regexp_replace(field_value ->> rest, '[^0-9]', '', 'g');
          if digits <> '' then parts := array_append(parts, digits); end if;
        end if;
      end if;
    end if;
  end loop;
  txt := public.lf_search_amounts(p_collection, p_data);
  if txt <> '' then parts := array_append(parts, txt); end if;
  return left(array_to_string(parts, ' '), 32000);
exception when others then
  -- A search text must never stop a save. A value nobody can read simply adds no searchable text.
  return '';
end $$;

alter table public."invoices" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('invoices', data))) stored;
alter table public."bills" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('bills', data))) stored;
alter table public."estimates" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('estimates', data))) stored;
alter table public."purchaseOrders" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('purchaseOrders', data))) stored;
alter table public."creditNotes" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('creditNotes', data))) stored;
alter table public."vendorCredits" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('vendorCredits', data))) stored;
alter table public."customers" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('customers', data))) stored;
alter table public."vendors" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('vendors', data))) stored;
alter table public."transactions" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('transactions', data))) stored;
alter table public."journalEntries" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('journalEntries', data))) stored;
alter table public."payments" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('payments', data))) stored;
alter table public."projects" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('projects', data))) stored;
alter table public."inventory" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('inventory', data))) stored;
alter table public."documents" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('documents', data))) stored;
alter table public."employees" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('employees', data))) stored;
alter table public."chartAccounts" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('chartAccounts', data))) stored;
alter table public."recurring" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('recurring', data))) stored;
alter table public."leads" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('leads', data))) stored;
alter table public."deals" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('deals', data))) stored;

-- Drop the old whole-JSON indexes if an earlier copy of this draft migration created them.
drop index if exists public."invoices_search_trgm";
drop index if exists public."bills_search_trgm";
drop index if exists public."estimates_search_trgm";
drop index if exists public."purchaseOrders_search_trgm";
drop index if exists public."creditNotes_search_trgm";
drop index if exists public."vendorCredits_search_trgm";
drop index if exists public."customers_search_trgm";
drop index if exists public."vendors_search_trgm";
drop index if exists public."transactions_search_trgm";
drop index if exists public."journalEntries_search_trgm";
drop index if exists public."payments_search_trgm";
drop index if exists public."projects_search_trgm";
drop index if exists public."inventory_search_trgm";
drop index if exists public."documents_search_trgm";
drop index if exists public."employees_search_trgm";
drop index if exists public."chartAccounts_search_trgm";
drop index if exists public."recurring_search_trgm";
drop index if exists public."leads_search_trgm";
drop index if exists public."deals_search_trgm";

create index if not exists "invoices_search_text_trgm" on public."invoices" using gin (search_text gin_trgm_ops);
create index if not exists "bills_search_text_trgm" on public."bills" using gin (search_text gin_trgm_ops);
create index if not exists "estimates_search_text_trgm" on public."estimates" using gin (search_text gin_trgm_ops);
create index if not exists "purchaseOrders_search_text_trgm" on public."purchaseOrders" using gin (search_text gin_trgm_ops);
create index if not exists "creditNotes_search_text_trgm" on public."creditNotes" using gin (search_text gin_trgm_ops);
create index if not exists "vendorCredits_search_text_trgm" on public."vendorCredits" using gin (search_text gin_trgm_ops);
create index if not exists "customers_search_text_trgm" on public."customers" using gin (search_text gin_trgm_ops);
create index if not exists "vendors_search_text_trgm" on public."vendors" using gin (search_text gin_trgm_ops);
create index if not exists "transactions_search_text_trgm" on public."transactions" using gin (search_text gin_trgm_ops);
create index if not exists "journalEntries_search_text_trgm" on public."journalEntries" using gin (search_text gin_trgm_ops);
create index if not exists "payments_search_text_trgm" on public."payments" using gin (search_text gin_trgm_ops);
create index if not exists "projects_search_text_trgm" on public."projects" using gin (search_text gin_trgm_ops);
create index if not exists "inventory_search_text_trgm" on public."inventory" using gin (search_text gin_trgm_ops);
create index if not exists "documents_search_text_trgm" on public."documents" using gin (search_text gin_trgm_ops);
create index if not exists "employees_search_text_trgm" on public."employees" using gin (search_text gin_trgm_ops);
create index if not exists "chartAccounts_search_text_trgm" on public."chartAccounts" using gin (search_text gin_trgm_ops);
create index if not exists "recurring_search_text_trgm" on public."recurring" using gin (search_text gin_trgm_ops);
create index if not exists "leads_search_text_trgm" on public."leads" using gin (search_text gin_trgm_ops);
create index if not exists "deals_search_text_trgm" on public."deals" using gin (search_text gin_trgm_ops);
