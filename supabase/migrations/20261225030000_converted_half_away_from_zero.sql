-- An amount converted to the books' currency that lands on exactly half a cent (BUG-40b of #1671, and the entries themselves).
-- floor(x + 0.5) takes 44.5 to 45 and -44.5 to -44, so the two sides of one entry differed by a cent and the balance check then
-- took it off the larger side. The program rounds half away from zero everywhere (`roundConverted`); so do these two now.
-- Only the rounding line of each function changes. Entries keep the amounts they were saved with; only the copy of their lines
-- (`transaction_lines`) follows the new rounding.

create or replace function public.lf_enforce_balanced_ledger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  st text;
  ws text;
  tx_currency text;
  home_currency text := 'USD';
  digit_shift int := 0;
  lines_val jsonb;
  settled_lines jsonb := '[]'::jsonb;
  line_count int;
  i int;
  elem jsonb;
  amt_text text;
  base_text text;
  amt_cents bigint;
  base_value bigint;
  net_cents bigint := 0;
  explicit_home_cents bigint := 0;
  home_cents bigint := 0;
  any_base boolean := false;
  all_base boolean := true;
  all_rate_one boolean := true;
  fx_rate numeric := 1;
  line_rate numeric;
  residual bigint;
  largest_index int := 1;
  largest_abs numeric := -1;
  base_values bigint[] := array[]::bigint[];
  foreign_rates numeric[] := array[]::numeric[];
begin
  if tg_table_schema = 'public' and current_user not in ('anon', 'authenticated')
     and current_setting('lf.allow_corrupt_fixture', true) = 'on' then
    return new;
  end if;

  ws := coalesce(new.workspace_id, new.data->>'workspaceId', '');
  st := lower(coalesce(new.data->>'status', 'completed'));
  if st in ('draft', 'void', 'failed', 'deleted')
     or (new.data ? 'deletedAt' and new.data->'deletedAt' <> 'null'::jsonb and coalesce(new.data->>'deletedAt', '') <> '')
     or coalesce((new.data->'metadata'->>'isYearEndClose')::boolean, false)
     or coalesce((new.data->'metadata'->>'isGhost')::boolean, false)
     or coalesce(new.data->>'type', '') = 'forecast'
     or new.id like 'ghost-%'
     or ws in ('simulation', 'ghost-workspace') then
    return new;
  end if;

  if (new.data ? 'totalAmountCents') and jsonb_typeof(new.data->'totalAmountCents') = 'number' then
    if not ((new.data->>'totalAmountCents') ~ '^-?[0-9]+$') then
      raise exception 'Ledger totalAmountCents must be whole cents';
    end if;
  end if;

  if new.data ? 'exchangeRate' and jsonb_typeof(new.data->'exchangeRate') not in ('number', 'null') then
    raise exception 'Ledger exchangeRate must be a number';
  end if;
  if jsonb_typeof(new.data->'exchangeRate') = 'number' then
    fx_rate := coalesce((new.data->>'exchangeRate')::numeric, 1);
  end if;
  if fx_rate <= 0 then
    raise exception 'Ledger exchangeRate must be positive';
  end if;

  lines_val := new.data->'lines';
  if lines_val is null or jsonb_typeof(lines_val) <> 'array' then
    raise exception 'Posted ledger entry requires a JSON lines array';
  end if;

  line_count := jsonb_array_length(lines_val);
  if line_count < 2 then
    raise exception 'Posted ledger entry requires at least two lines (got %)', line_count;
  end if;

  tx_currency := upper(btrim(coalesce(new.data->>'currency', '')));
  if tx_currency <> '' and ws <> '' then
    if tg_table_schema = 'sandbox' then
      select coalesce(nullif(btrim(w.data->>'currency'), ''), 'USD')
        into home_currency
        from sandbox_read.workspaces w
       where w.id = ws
       limit 1;
    else
      select coalesce(nullif(btrim(w.data->>'currency'), ''), 'USD')
        into home_currency
        from public.workspaces w
       where w.id = ws
       limit 1;
    end if;
    home_currency := coalesce(home_currency, 'USD');
    digit_shift := public.lf_currency_digits(home_currency) - public.lf_currency_digits(tx_currency);
  end if;

  -- Keep this calculation byte-for-byte compatible with settleHomeCurrency in src/lib/txFilters.ts:
  -- line rates override the entry rate, CUR-1 scales foreign rates across minor-unit exponents,
  -- conversion rounds half away from zero (roundConverted in src/lib/currencyMinorUnits.ts), and a small residual at one foreign
  -- rate is assigned to the largest converted line.
  for elem in select value from jsonb_array_elements(lines_val) loop
    amt_text := elem->>'amountCents';
    if amt_text is null or not (amt_text ~ '^-?[0-9]+$') then
      raise exception 'Every ledger line requires whole-cent integer amountCents';
    end if;
    amt_cents := amt_text::bigint;
    net_cents := net_cents + amt_cents;

    if elem ? 'baseAmountCents' and jsonb_typeof(elem->'baseAmountCents') <> 'null' then
      base_text := elem->>'baseAmountCents';
      if base_text is null or not (base_text ~ '^-?[0-9]+$') then
        raise exception 'Every ledger line baseAmountCents must be whole cents';
      end if;
      any_base := true;
      explicit_home_cents := explicit_home_cents + base_text::bigint;
    else
      all_base := false;
    end if;

    if elem ? 'exchangeRate' and jsonb_typeof(elem->'exchangeRate') not in ('number', 'null') then
      raise exception 'Every ledger line exchangeRate must be a number';
    end if;
    if jsonb_typeof(elem->'exchangeRate') = 'number' then
      line_rate := coalesce((elem->>'exchangeRate')::numeric, fx_rate);
    else
      line_rate := fx_rate;
    end if;
    if line_rate <= 0 then
      raise exception 'Every ledger line exchangeRate must be positive';
    end if;

    if line_rate <> 1 then
      all_rate_one := false;
      if digit_shift <> 0 then
        line_rate := line_rate * power(10::numeric, digit_shift);
      end if;
      if not (line_rate = any(foreign_rates)) then
        foreign_rates := array_append(foreign_rates, line_rate);
      end if;
    end if;
    base_value := round(amt_cents::numeric * line_rate)::bigint;
    base_values := array_append(base_values, base_value);
    if abs(base_value::numeric) > largest_abs then
      largest_abs := abs(base_value::numeric);
      largest_index := array_length(base_values, 1);
    end if;
  end loop;

  if net_cents <> 0 then
    raise exception 'Double-entry violation: ledger lines must sum to 0 cents (got %)', net_cents;
  end if;

  if any_base and not all_base then
    raise exception 'Ledger baseAmountCents must be present on every line or none';
  end if;

  if all_base then
    if explicit_home_cents <> 0 then
      raise exception 'Double-entry violation: home-currency amounts must sum to 0 cents (got %)', explicit_home_cents;
    end if;
    return new;
  end if;

  if all_rate_one then
    return new;
  end if;

  for i in 1..line_count loop
    home_cents := home_cents + base_values[i];
  end loop;
  if home_cents = 0 then
    if digit_shift <> 0 then
      for i in 1..line_count loop
        settled_lines := settled_lines || jsonb_set(lines_val->(i - 1), '{baseAmountCents}', to_jsonb(base_values[i]), true);
      end loop;
      new.data := jsonb_set(new.data, '{lines}', settled_lines, true);
    end if;
    return new;
  end if;

  residual := home_cents;
  if cardinality(foreign_rates) > 1 or abs(residual) > line_count then
    raise exception 'Double-entry violation: home-currency amounts must sum to 0 cents (got %); add an exchange-difference line', home_cents;
  end if;

  base_values[largest_index] := base_values[largest_index] - residual;
  for i in 1..line_count loop
    settled_lines := settled_lines || jsonb_set(lines_val->(i - 1), '{baseAmountCents}', to_jsonb(base_values[i]), true);
  end loop;
  new.data := jsonb_set(new.data, '{lines}', settled_lines, true);
  return new;
end;
$$;

revoke execute on function public.lf_enforce_balanced_ledger() from public, anon, authenticated;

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
        base_amt := round(amt::numeric * line_rate)::bigint;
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

-- The copy of the lines says what the program reads. Only rows that differ are written, so people can go on working meanwhile.
update public.transaction_lines l
   set base_amount_cents = p.base_amount_cents
  from public.transactions t
  left join public.workspaces w on w.id = coalesce(t.workspace_id, t.data->>'workspaceId', '')
  cross join lateral public.lf_extract_transaction_lines_in(
    t.id, coalesce(t.workspace_id, t.data->>'workspaceId', ''), t.data, coalesce(nullif(btrim(w.data->>'currency'), ''), 'USD')
  ) p
 where l.workspace_id = p.workspace_id and l.transaction_id = p.transaction_id and l.line_idx = p.line_idx
   and l.base_amount_cents is distinct from p.base_amount_cents;
