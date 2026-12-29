-- AI #3 (#1620): SF-57 search folds every alphabet, not only Latin and Hebrew; SF-58 removes the
-- default browser write grants from leads and deals. Safe to run twice.

-- Lowercase every letter, decompose precomposed letters (the same as the TypeScript NFD fold), drop
-- combining marks and punctuation, and keep the Latin diacritic folding.
create or replace function public.lf_search_fold(p_text text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(
    regexp_replace(
      translate(
        lower(normalize(coalesce(p_text, ''), NFD)),
        'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
        'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'
      ),
      E'[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670\u06d6-\u06ed\u3099-\u309a]+', '', 'g'
    ),
    E'[^[:alnum:]\u00c0-\u024f\u0370-\u03ff\u0400-\u052f\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\u0900-\u097f\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff10-\uff19\uff66-\uff9f]+', ' ', 'g'
  ))
$$;

-- Existing rows were stored with the old fold. Re-save the rows whose search_text differs from
-- the new fold in bounded batches, so every stored column is rebuilt without one large update.
-- Saving a row again recomputes its generated search_text column.
do $$
declare
  batch_size constant int := 500;
  collection text;
  affected int;
begin
  foreach collection in array array[
    'invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits',
    'customers', 'vendors', 'transactions', 'journalEntries', 'payments', 'projects',
    'inventory', 'documents', 'employees', 'chartAccounts', 'recurring', 'leads', 'deals'
  ] loop
    loop
      execute format($f$
        update public.%1$I as row_to_rebuild
        set data = row_to_rebuild.data
        where row_to_rebuild.ctid = any(array(
          select candidate.ctid
          from public.%1$I as candidate
          where candidate.search_text is distinct from public.lf_search_fold(public.lf_search_text(%2$L, candidate.data))
          limit %3$s
        ))
      $f$, collection, collection, batch_size);
      get diagnostics affected = row_count;
      exit when affected = 0;
    end loop;
  end loop;
end $$;

-- Rebuild any index that indexes the fold function directly; the trigram indexes on search_text
-- stay current through the row updates above.
do $$
declare
  index_row record;
begin
  for index_row in
    select schemaname, indexname
    from pg_indexes
    where schemaname = 'public' and indexdef ilike '%lf_search_fold%'
  loop
    execute format('reindex index %I.%I', index_row.schemaname, index_row.indexname);
  end loop;
end $$;

revoke insert, update, delete on public."leads" from authenticated;
revoke insert, update, delete on public."deals" from authenticated;
