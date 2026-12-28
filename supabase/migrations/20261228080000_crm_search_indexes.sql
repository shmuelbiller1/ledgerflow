-- CRM leads and deals join server search. Add their allowlisted paths and expected deal amount to
-- the generated search text functions, and add the small search_text column and trigram indexes.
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

create or replace function public.lf_search_amounts(p_collection text, p_data jsonb) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  fields text[] := array[]::text[];
  line_fields text[] := array['amountCents', 'rateCents', 'unitPriceCents', 'totalCents', 'priceCents', 'valueCents']::text[];
  field text;
  arr text;
  elem jsonb;
  txt text;
  cur text := upper(btrim(coalesce(p_data->>'currency', '')));
  home text;
  entry_total jsonb;
  parts text[] := array[]::text[];
begin
  if cur = '' then return ''; end if;
  if p_collection in ('transactions', 'journalEntries') then
    select upper(btrim(coalesce(nullif(w.data->>'currency', ''), 'USD')))
      into home
      from public.workspaces w
      where w.id = p_data->>'workspaceId'
      limit 1;
    home := coalesce(home, 'USD');
    entry_total := null;
    if cur <> home then
      select to_jsonb(coalesce(sum(case when jsonb_typeof(elem->'amountCents') = 'number' and (elem->>'amountCents')::numeric > 0 then (elem->>'amountCents')::numeric else 0 end), 0))
        into entry_total
        from jsonb_array_elements(coalesce(p_data -> 'lines', '[]'::jsonb)) elem;
    end if;
    if entry_total is null or entry_total = '0'::jsonb then
      entry_total := p_data -> 'totalAmountCents';
    end if;
    txt := public.lf_search_amount(entry_total, cur);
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
        for elem in select * from jsonb_array_elements(p_data -> arr) loop
          if jsonb_typeof(elem) = 'object' then
            foreach field in array line_fields loop
              txt := public.lf_search_amount(elem -> field, cur);
              if txt <> '' then parts := array_append(parts, txt); end if;
            end loop;
          end if;
        end loop;
      end if;
    end loop;
  end if;
  return array_to_string(parts, ' ');
end $$;

alter table public."leads" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('leads', data))) stored;
alter table public."deals" add column if not exists search_text text generated always as (public.lf_search_fold(public.lf_search_text('deals', data))) stored;

create index if not exists "leads_search_text_trgm" on public."leads" using gin (search_text gin_trgm_ops);
create index if not exists "deals_search_text_trgm" on public."deals" using gin (search_text gin_trgm_ops);
