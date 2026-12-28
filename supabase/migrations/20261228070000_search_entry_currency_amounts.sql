-- A foreign entry keeps its total in the books' currency and its lines in their own.
-- Search text must use the entry-currency total (entryCurrencyTotal), not the books-currency total.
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
