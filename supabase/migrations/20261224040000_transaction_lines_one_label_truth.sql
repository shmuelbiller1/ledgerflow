-- ARCH-2: one place for a line's labels. `transaction_lines` is a copy of every ledger line; it must give each line the
-- same labels as the program does (`storedLineDimension` in src/lib/dimensionUtils.ts). It did not:
--   a project held only in the line's `dimensions` map left `project_id` empty;
--   the older `department` and `project` fields never reached `dimensions`;
--   a class or location on the whole entry won over the line's own older field;
--   "label:value" tags, `classId` and `locationId` were not read.
-- Order, as in the program: the line's map, its older field, a tag (the line's, then the entry's), the entry's own labels.
-- Amounts, dates, accounts and parties are extracted exactly as before (CUR-4). The earlier migration is not edited; this
-- replaces the one function in place and rebuilds the copy. Nothing in "transactions" changes. Safe to run twice.

create or replace function public.lf_extract_transaction_lines_in(tx_id text, ws text, data jsonb, books_currency text)
returns table (
  workspace_id text,
  transaction_id text,
  line_idx integer,
  book_date text,
  is_postable boolean,
  account_id text,
  amount_cents bigint,
  base_amount_cents bigint,
  party_id text,
  project_id text,
  dimensions jsonb
)
language plpgsql immutable set search_path = ''
as $$
declare
  postable boolean;
  entry_date text;
  entry_party text;
  entry_dims jsonb := '{}'::jsonb;
  fx_rate numeric := 1;
  tx_currency text;
  digit_shift int := 0;
  elem jsonb;
  idx integer := 0;
  amt bigint;
  base_amt bigint;
  line_rate numeric;
  line_dims jsonb;
  entry_tags jsonb := '[]'::jsonb;
  field text;
  tag text;
  tag_key text;
begin
  if coalesce(ws, '') = '' or coalesce(tx_id, '') = '' then
    return;
  end if;
  if data is null or jsonb_typeof(data->'lines') <> 'array' then
    return;
  end if;

  postable := coalesce(public.lf_tx_is_postable(tx_id, ws, data), false);
  entry_date := left(coalesce(data->>'date', ''), 10);
  entry_party := coalesce(
    nullif(btrim(data->>'customerId'), ''),
    nullif(btrim(data->>'vendorId'), ''),
    nullif(btrim(data->>'partyId'), '')
  );
  -- what the whole entry says, used only by a line that says nothing itself
  select coalesce(jsonb_object_agg(d.key, d.value), '{}'::jsonb) into entry_dims
    from jsonb_each_text(case when jsonb_typeof(data->'dimensions') = 'object' then data->'dimensions' else '{}'::jsonb end) d
   where btrim(coalesce(d.value, '')) not in ('', 'Unassigned');
  entry_dims := jsonb_strip_nulls(jsonb_build_object(
    'project', nullif(btrim(data->>'projectId'), ''),
    'class', nullif(btrim(data->>'classId'), ''),
    'location', nullif(btrim(data->>'locationId'), '')
  )) || entry_dims;
  if jsonb_typeof(data->'tags') = 'array' then
    entry_tags := data->'tags';
  end if;
  if jsonb_typeof(data->'exchangeRate') = 'number' then
    fx_rate := coalesce((data->>'exchangeRate')::numeric, 1);
    if fx_rate <= 0 then fx_rate := 1; end if;
  end if;

  -- CUR-4: the entry's currency against the books' (an old workspace with none set is in USD, as the
  -- balance trigger and settleHomeCurrency assume). An entry without a currency is in the books' currency.
  tx_currency := upper(btrim(coalesce(data->>'currency', '')));
  if tx_currency <> '' then
    digit_shift := public.lf_currency_digits(coalesce(nullif(btrim(books_currency), ''), 'USD'))
      - public.lf_currency_digits(tx_currency);
  end if;

  for elem in select value from jsonb_array_elements(data->'lines') loop
    if jsonb_typeof(elem) = 'object' then
      if (elem->>'amountCents') ~ '^-?[0-9]+$' then
        amt := (elem->>'amountCents')::bigint;
      elsif (elem->>'amountCents') ~ '^-?[0-9]+(\.[0-9]+)?$' then
        amt := round((elem->>'amountCents')::numeric)::bigint;
      else
        amt := 0;
      end if;

      if (elem->>'baseAmountCents') ~ '^-?[0-9]+$' then
        base_amt := (elem->>'baseAmountCents')::bigint;
      else
        line_rate := fx_rate;
        if jsonb_typeof(elem->'exchangeRate') = 'number' then
          line_rate := coalesce((elem->>'exchangeRate')::numeric, fx_rate);
          if line_rate <= 0 then line_rate := fx_rate; end if;
        end if;
        if line_rate <> 1 and digit_shift <> 0 then
          line_rate := line_rate * power(10::numeric, digit_shift);
        end if;
        base_amt := floor(amt::numeric * line_rate + 0.5)::bigint;
      end if;

      -- the line's own labels: its map, then the older fields, then a "label:value" tag; then the entry's
      select coalesce(jsonb_object_agg(d.key, d.value), '{}'::jsonb) into line_dims
        from jsonb_each_text(case when jsonb_typeof(elem->'dimensions') = 'object' then elem->'dimensions' else '{}'::jsonb end) d
       where btrim(coalesce(d.value, '')) not in ('', 'Unassigned');
      foreach field in array array['class', 'location', 'project', 'department'] loop
        if not (line_dims ? field) and btrim(coalesce(elem->>field, '')) not in ('', 'Unassigned') then
          line_dims := line_dims || jsonb_build_object(field, elem->>field);
        end if;
      end loop;
      for tag in
        select t.value from jsonb_array_elements_text(
          (case when jsonb_typeof(elem->'tags') = 'array' then elem->'tags' else '[]'::jsonb end) || entry_tags
        ) with ordinality t(value, n) where strpos(t.value, ':') > 0 order by t.n
      loop
        tag_key := lower(btrim(split_part(tag, ':', 1)));
        if tag_key not in ('', 'category') and not (line_dims ? tag_key)
          and btrim(substr(tag, strpos(tag, ':') + 1)) not in ('', 'Unassigned') then
          line_dims := line_dims || jsonb_build_object(tag_key, btrim(substr(tag, strpos(tag, ':') + 1)));
        end if;
      end loop;
      line_dims := entry_dims || line_dims;

      workspace_id := ws;
      transaction_id := tx_id;
      line_idx := idx;
      book_date := entry_date;
      is_postable := postable;
      account_id := coalesce(elem->>'accountId', '');
      amount_cents := amt;
      base_amount_cents := base_amt;
      party_id := coalesce(
        nullif(btrim(elem->>'partyId'), ''),
        nullif(btrim(elem->>'customerId'), ''),
        nullif(btrim(elem->>'vendorId'), ''),
        entry_party
      );
      project_id := coalesce(line_dims->>'project', nullif(btrim(elem->>'projectId'), ''));
      dimensions := line_dims;
      return next;
    end if;
    idx := idx + 1;
  end loop;
end;
$$;

revoke execute on function public.lf_extract_transaction_lines_in(text, text, jsonb, text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- Rebuild the copy of every existing entry with the corrected labels.
select public.lf_rebuild_workspace_transaction_lines(null);
