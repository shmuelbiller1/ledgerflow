-- F-0 (AI #21, 1 Jan 2027): finish the ledger lines table with typed columns, database checks and a
-- preflight that reports old rows. Reports still read the JSON documents; this migration only fills the
-- columns on the existing public.transaction_lines copy (and its sandbox overlay) and checks new writes.
--
-- Columns added:
--   company_id     the line's value on the workspace's isWorld axis (id world preferred, else the first
--                  isWorld axis; an old book with no axes uses the default world axis). Null when the line
--                  names no company. The full label map stays in dimensions.
--   currency       the entry's currency (upper case), else the books' currency (USD for an old unnamed book).
--   exchange_rate  the line's positive rate, else the entry's positive rate, else 1, as quoted (before
--                  the CUR-1 minor-unit shift). Numeric, strictly positive.
--
-- Checks for new or changed rows (constraints are NOT VALID so old rows stay exactly as they are; the
-- preflight below reports any old row that would not satisfy them):
--   real calendar day in book_date, a known ISO 4217 currency with a minor unit (no ZZZ, XXX, XTS),
--   positive exchange_rate, not-blank company_id;
--   and a deferred constraint trigger: every postable entry's copied lines sum to 0 in amount_cents and
--   base_amount_cents at commit (drafts, void, forecasts and ghost fixtures are not blocked).
--
-- No report reads the new columns yet; each report moves in its own later PR with parity tests.
-- No unique invoice-number rule here (that rule is agreed after #2176). Safe to run twice.

-- ============================================================================
-- 1. Helpers: real day, known ISO 4217 currency, company axis
-- ============================================================================

create or replace function public.lf_is_real_date(p_day text)
returns boolean
language plpgsql immutable set search_path = ''
as $$
begin
  if p_day is null or p_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or left(p_day, 4) = '0000' then
    return false;
  end if;
  perform p_day::date;
  return true;
exception when others then
  return false;
end;
$$;

revoke execute on function public.lf_is_real_date(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- ISO 4217 List One currencies that have a minor unit, the same list as
-- src/lib/isoCurrencyReference.ts without the N.A. codes (XTS, XXX and the metals/units). ZZZ is not ISO.
-- A test keeps this list equal to the TypeScript reference.
create or replace function public.lf_is_known_currency(p_code text)
returns boolean
language sql immutable set search_path = ''
as $$
  select upper(btrim(coalesce(p_code, ''))) in (
        'AED', 'AFN', 'ALL', 'AMD', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT',
    'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BOV', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD',
    'CAD', 'CDF', 'CHE', 'CHF', 'CHW', 'CLF', 'CLP', 'CNY', 'COP', 'COU', 'CRC', 'CUC',
    'CUP', 'CVE', 'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD',
    'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF', 'GTQ', 'GYD', 'HKD', 'HNL', 'HTG',
    'HUF', 'IDR', 'ILS', 'INR', 'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS',
    'KHR', 'KMF', 'KPW', 'KRW', 'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL',
    'LYD', 'MAD', 'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK',
    'MXN', 'MXV', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR', 'PAB',
    'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD', 'RUB', 'RWF', 'SAR',
    'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC',
    'SYP', 'SZL', 'THB', 'TJS', 'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH',
    'UGX', 'USD', 'USN', 'UYI', 'UYU', 'UYW', 'UZS', 'VED', 'VES', 'VND', 'VUV', 'WST',
    'XAD', 'XAF', 'XCD', 'XCG', 'XOF', 'XPF', 'YER', 'ZAR', 'ZMW', 'ZWG'
  )
$$;

revoke execute on function public.lf_is_known_currency(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- The workspace's company axis id from its dimensions JSON: the first isWorld axis, preferring id world;
-- an old book with no configured axes uses the default world axis; a configured list without one is null.
create or replace function public.lf_company_axis_of(p_ws jsonb)
returns text
language sql immutable set search_path = ''
as $$
  select coalesce(
    (select d.elem->>'id'
       from jsonb_array_elements(case when jsonb_typeof(p_ws->'dimensions') = 'array' then p_ws->'dimensions' else '[]'::jsonb end) d(elem)
      where d.elem->'isWorld' = 'true'::jsonb and coalesce(d.elem->>'id', '') <> ''
      order by case when d.elem->>'id' = 'world' then 0 else 1 end
      limit 1),
    (select d.elem->>'id'
       from jsonb_array_elements(case when jsonb_typeof(p_ws->'dimensions') = 'array' then p_ws->'dimensions' else '[]'::jsonb end) d(elem)
      where d.elem->>'id' = 'world'
      limit 1),
    case
      when jsonb_typeof(p_ws->'dimensions') = 'array' and jsonb_array_length(p_ws->'dimensions') > 0 then null
      else 'world'
    end
  )
$$;

revoke execute on function public.lf_company_axis_of(jsonb)
  from public, anon, authenticated, service_role, lf_sandbox;

create or replace function public.lf_workspace_company_axis(ws text)
returns text
language sql stable set search_path = ''
as $$
  select public.lf_company_axis_of(coalesce(
    (select w.data from public.workspaces w where w.id = ws limit 1),
    '{}'::jsonb
  ))
$$;

revoke execute on function public.lf_workspace_company_axis(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- ============================================================================
-- 2. Typed columns on public.transaction_lines and sandbox.transaction_lines
-- ============================================================================

alter table public.transaction_lines
  add column if not exists company_id text,
  add column if not exists currency text,
  add column if not exists exchange_rate numeric not null default 1;

alter table sandbox.transaction_lines
  add column if not exists company_id text,
  add column if not exists currency text,
  add column if not exists exchange_rate numeric not null default 1;

create index if not exists transaction_lines_ws_postable_company_date_idx
  on public.transaction_lines (workspace_id, is_postable, company_id, book_date);

create index if not exists sandbox_transaction_lines_ws_company_date_idx
  on sandbox.transaction_lines (sandbox_id, workspace_id, is_postable, company_id, book_date);

-- ============================================================================
-- 3. Extractor: add company_id, currency, exchange_rate
-- ============================================================================

drop function if exists public.lf_extract_transaction_lines(text, text, jsonb);
drop function if exists public.lf_extract_transaction_lines_in(text, text, jsonb, text);

create or replace function public.lf_extract_transaction_lines_core(
  tx_id text,
  ws text,
  data jsonb,
  books_currency text,
  company_axis text
)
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
  dimensions jsonb,
  company_id text,
  currency text,
  exchange_rate numeric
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
  line_currency text;
  digit_shift int := 0;
  elem jsonb;
  idx integer := 0;
  amt bigint;
  base_amt bigint;
  line_rate numeric;
  raw_rate numeric;
  line_dims jsonb;
  entry_tags jsonb := '[]'::jsonb;
  field text;
  tag text;
  tag_key text;
  line_company text;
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
    line_currency := tx_currency;
    digit_shift := public.lf_currency_digits(coalesce(nullif(btrim(books_currency), ''), 'USD'))
      - public.lf_currency_digits(tx_currency);
  else
    line_currency := upper(btrim(coalesce(nullif(btrim(books_currency), ''), 'USD')));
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

      -- F-0: the quoted rate (a line rate overrides the entry rate), positive else 1; the same rate converts.
      raw_rate := fx_rate;
      if jsonb_typeof(elem->'exchangeRate') = 'number' then
        raw_rate := coalesce((elem->>'exchangeRate')::numeric, fx_rate);
        if raw_rate <= 0 then raw_rate := fx_rate; end if;
      end if;

      if (elem->>'baseAmountCents') ~ '^-?[0-9]+$' then
        base_amt := (elem->>'baseAmountCents')::bigint;
      else
        line_rate := raw_rate;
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

      -- F-0: typed company from the workspace's company axis, if the line names one
      line_company := null;
      if coalesce(company_axis, '') <> '' then
        line_company := nullif(btrim(coalesce(line_dims->>company_axis, '')), '');
        if line_company = 'Unassigned' then line_company := null; end if;
      end if;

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
      company_id := line_company;
      currency := line_currency;
      exchange_rate := raw_rate;
      return next;
    end if;
    idx := idx + 1;
  end loop;
end;
$$;

revoke execute on function public.lf_extract_transaction_lines_core(text, text, jsonb, text, text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- The four-argument entry point stays for callers that pass the books' currency themselves; it looks up the
-- workspace's company axis, so it reads public.workspaces and is stable.
create or replace function public.lf_extract_transaction_lines_in(
  tx_id text,
  ws text,
  data jsonb,
  books_currency text
)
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
  dimensions jsonb,
  company_id text,
  currency text,
  exchange_rate numeric
)
language sql stable set search_path = ''
as $$
  select * from public.lf_extract_transaction_lines_core(
    tx_id, ws, data, books_currency, public.lf_workspace_company_axis(ws)
  )
$$;

revoke execute on function public.lf_extract_transaction_lines_in(text, text, jsonb, text)
  from public, anon, authenticated, service_role, lf_sandbox;

create or replace function public.lf_extract_transaction_lines(tx_id text, ws text, data jsonb)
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
  dimensions jsonb,
  company_id text,
  currency text,
  exchange_rate numeric
)
language sql stable set search_path = ''
as $$
  select * from public.lf_extract_transaction_lines_core(
    tx_id, ws, data, public.lf_workspace_books_currency(ws), public.lf_workspace_company_axis(ws)
  )
$$;

revoke execute on function public.lf_extract_transaction_lines(text, text, jsonb)
  from public, anon, authenticated, service_role, lf_sandbox;

-- ============================================================================
-- 4. Trigger and rebuild write the typed columns
-- ============================================================================

create or replace function public.lf_sync_transaction_lines()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_ws text;
  new_ws text;
  books text;
  company_axis text;
  ws_data jsonb;
begin
  if tg_table_schema = 'sandbox' then
    if tg_op in ('UPDATE', 'DELETE') then
      old_ws := coalesce(old.workspace_id, old.data->>'workspaceId', '');
      delete from sandbox.transaction_lines
       where sandbox_id = old.sandbox_id
         and workspace_id = old_ws
         and transaction_id = old.id;
    end if;
    if tg_op in ('INSERT', 'UPDATE') and not coalesce(new.deleted, false) then
      new_ws := coalesce(new.workspace_id, new.data->>'workspaceId', '');
      select nullif(btrim(w.data->>'currency'), '') into books
        from sandbox_read.workspaces w where w.id = new_ws limit 1;
      books := coalesce(books, public.lf_workspace_books_currency(new_ws));
      ws_data := null;
      select coalesce(w.data, '{}'::jsonb) into ws_data
        from sandbox_read.workspaces w where w.id = new_ws limit 1;
      if ws_data is null then
        select coalesce(w.data, '{}'::jsonb) into ws_data
          from public.workspaces w where w.id = new_ws limit 1;
      end if;
      company_axis := public.lf_company_axis_of(coalesce(ws_data, '{}'::jsonb));
      insert into sandbox.transaction_lines (
        sandbox_id, workspace_id, transaction_id, line_idx, book_date, is_postable,
        account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions,
        company_id, currency, exchange_rate
      )
      select
        new.sandbox_id, p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
        p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions,
        p.company_id, p.currency, p.exchange_rate
      from public.lf_extract_transaction_lines_core(new.id, new_ws, new.data, books, company_axis) p;
    end if;
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    old_ws := coalesce(old.workspace_id, old.data->>'workspaceId', '');
    delete from public.transaction_lines
     where workspace_id = old_ws
       and transaction_id = old.id;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    new_ws := coalesce(new.workspace_id, new.data->>'workspaceId', '');
    ws_data := null;
    select coalesce(w.data, '{}'::jsonb) into ws_data
      from public.workspaces w where w.id = new_ws limit 1;
    company_axis := public.lf_company_axis_of(coalesce(ws_data, '{}'::jsonb));
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions,
      company_id, currency, exchange_rate
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions,
      p.company_id, p.currency, p.exchange_rate
    from public.lf_extract_transaction_lines_core(
      new.id, new_ws, new.data, public.lf_workspace_books_currency(new_ws), company_axis
    ) p;
  end if;

  return null;
end;
$$;

revoke execute on function public.lf_sync_transaction_lines()
  from public, anon, authenticated, service_role, lf_sandbox;

create or replace function public.lf_rebuild_workspace_transaction_lines(target_ws text default null)
returns bigint
language plpgsql set search_path = ''
as $$
declare
  projected_count bigint := 0;
begin
  if target_ws is null then
    delete from public.transaction_lines;
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions,
      company_id, currency, exchange_rate
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions,
      p.company_id, p.currency, p.exchange_rate
    from public."transactions" t
    left join public.workspaces w
      on w.id = coalesce(t.workspace_id, t.data->>'workspaceId', '')
    cross join lateral public.lf_extract_transaction_lines_core(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data,
      coalesce(nullif(btrim(w.data->>'currency'), ''), 'USD'),
      public.lf_company_axis_of(w.data)
    ) p;
    select count(*) into projected_count from public.transaction_lines;
  else
    delete from public.transaction_lines where workspace_id = target_ws;
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions,
      company_id, currency, exchange_rate
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions,
      p.company_id, p.currency, p.exchange_rate
    from public."transactions" t
    left join public.workspaces w on w.id = target_ws
    cross join lateral public.lf_extract_transaction_lines_core(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data,
      coalesce(nullif(btrim(w.data->>'currency'), ''), public.lf_workspace_books_currency(target_ws)),
      public.lf_company_axis_of(w.data)
    ) p
    where t.workspace_id = target_ws;
    select count(*) into projected_count from public.transaction_lines where workspace_id = target_ws;
  end if;
  return projected_count;
end;
$$;

revoke execute on function public.lf_rebuild_workspace_transaction_lines(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- Fill the typed columns on the existing copy of every ledger line (the transactions themselves do not change).
select public.lf_rebuild_workspace_transaction_lines(null);

-- ============================================================================
-- 5. Database checks for new or changed rows (old rows are left as they are)
-- ============================================================================

alter table public.transaction_lines
  alter column currency set not null;

alter table sandbox.transaction_lines
  alter column currency set not null;

alter table public.transaction_lines
  drop constraint if exists transaction_lines_book_date_real,
  drop constraint if exists transaction_lines_currency_known,
  drop constraint if exists transaction_lines_exchange_rate_positive,
  drop constraint if exists transaction_lines_company_not_blank;

alter table public.transaction_lines
  add constraint transaction_lines_book_date_real check (public.lf_is_real_date(book_date)) not valid,
  add constraint transaction_lines_currency_known check (currency = upper(btrim(currency)) and public.lf_is_known_currency(currency)) not valid,
  add constraint transaction_lines_exchange_rate_positive check (exchange_rate > 0) not valid,
  add constraint transaction_lines_company_not_blank check (company_id is null or btrim(company_id) <> '') not valid;

alter table sandbox.transaction_lines
  drop constraint if exists sandbox_transaction_lines_book_date_real,
  drop constraint if exists sandbox_transaction_lines_currency_known,
  drop constraint if exists sandbox_transaction_lines_exchange_rate_positive,
  drop constraint if exists sandbox_transaction_lines_company_not_blank;

alter table sandbox.transaction_lines
  add constraint sandbox_transaction_lines_book_date_real check (public.lf_is_real_date(book_date)) not valid,
  add constraint sandbox_transaction_lines_currency_known check (currency = upper(btrim(currency)) and public.lf_is_known_currency(currency)) not valid,
  add constraint sandbox_transaction_lines_exchange_rate_positive check (exchange_rate > 0) not valid,
  add constraint sandbox_transaction_lines_company_not_blank check (company_id is null or btrim(company_id) <> '') not valid;

-- Balance at commit entry: every postable entry's copied lines sum to 0 in both currencies. The trigger is
-- deferred, so all lines of a write are present when it checks. Drafts, void, forecasts and ghost fixtures
-- have is_postable = false and are not blocked.
create or replace function public.lf_check_transaction_lines_balance()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ws text;
  tx_id text;
  box_id uuid;
  amount_sum bigint;
  base_sum bigint;
  any_postable boolean;
begin
  if tg_table_schema = 'sandbox' then
    if tg_op = 'DELETE' then
      ws := old.workspace_id;
      tx_id := old.transaction_id;
      box_id := old.sandbox_id;
    else
      ws := new.workspace_id;
      tx_id := new.transaction_id;
      box_id := new.sandbox_id;
    end if;
    select coalesce(sum(l.amount_cents), 0), coalesce(sum(l.base_amount_cents), 0), coalesce(bool_or(l.is_postable), false)
      into amount_sum, base_sum, any_postable
      from sandbox.transaction_lines l
     where l.sandbox_id = box_id and l.workspace_id = ws and l.transaction_id = tx_id;
  else
    if tg_op = 'DELETE' then
      ws := old.workspace_id;
      tx_id := old.transaction_id;
    else
      ws := new.workspace_id;
      tx_id := new.transaction_id;
    end if;
    select coalesce(sum(l.amount_cents), 0), coalesce(sum(l.base_amount_cents), 0), coalesce(bool_or(l.is_postable), false)
      into amount_sum, base_sum, any_postable
      from public.transaction_lines l
     where l.workspace_id = ws and l.transaction_id = tx_id;
  end if;

  if not any_postable then
    return null;
  end if;
  if amount_sum <> 0 then
    raise exception 'Ledger lines for transaction % do not balance: amount_cents sum is % (must be 0)', tx_id, amount_sum
      using errcode = '23514';
  end if;
  if base_sum <> 0 then
    raise exception 'Ledger lines for transaction % do not balance: base_amount_cents sum is % (must be 0)', tx_id, base_sum
      using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke execute on function public.lf_check_transaction_lines_balance()
  from public, anon, authenticated, service_role, lf_sandbox;

drop trigger if exists lf_transaction_lines_balanced on public.transaction_lines;
create constraint trigger lf_transaction_lines_balanced
  after insert or update or delete on public.transaction_lines
  deferrable initially deferred
  for each row execute function public.lf_check_transaction_lines_balance();

drop trigger if exists lf_transaction_lines_balanced on sandbox.transaction_lines;
create constraint trigger lf_transaction_lines_balanced
  after insert or update or delete on sandbox.transaction_lines
  deferrable initially deferred
  for each row execute function public.lf_check_transaction_lines_balance();

-- An entry that names no currency is in the books' own currency. When a workspace's home currency is corrected
-- (#1319 ANY-8 a), those entries keep no currency field, so their copied lines must take the new home currency.
create or replace function public.lf_sync_workspace_line_currency()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  new_currency text;
begin
  if new.data->>'currency' is not distinct from old.data->>'currency' then
    return null;
  end if;
  new_currency := upper(btrim(coalesce(nullif(btrim(new.data->>'currency'), ''), 'USD')));
  if tg_table_schema = 'sandbox' then
    update sandbox.transaction_lines l
       set currency = new_currency
      from sandbox.transactions t
     where l.sandbox_id = new.sandbox_id
       and l.workspace_id = coalesce(new.workspace_id, new.id)
       and t.sandbox_id = l.sandbox_id
       and t.id = l.transaction_id
       and coalesce(nullif(btrim(t.data->>'currency'), ''), '') = '';
  else
    update public.transaction_lines l
       set currency = new_currency
      from public.transactions t
     where l.workspace_id = new.id
       and t.id = l.transaction_id
       and coalesce(nullif(btrim(t.data->>'currency'), ''), '') = '';
  end if;
  return null;
end;
$$;

revoke execute on function public.lf_sync_workspace_line_currency()
  from public, anon, authenticated, service_role, lf_sandbox;

drop trigger if exists lf_workspace_currency_lines on public.workspaces;
create trigger lf_workspace_currency_lines
  after update of data on public.workspaces
  for each row execute function public.lf_sync_workspace_line_currency();

drop trigger if exists lf_workspace_currency_lines on sandbox.workspaces;
create trigger lf_workspace_currency_lines
  after update of data on sandbox.workspaces
  for each row execute function public.lf_sync_workspace_line_currency();

-- ============================================================================
-- 6. Preflight: report old rows that do not satisfy the new columns and checks
--    (read-only; it never changes a row)
-- ============================================================================

create or replace function public.lf_f0_preflight()
returns table (
  workspace_id text,
  transaction_id text,
  line_idx integer,
  issue text,
  detail text
)
language sql stable security definer set search_path = ''
as $$
  select l.workspace_id, l.transaction_id, null::integer, 'unbalanced',
         'amount_cents sum ' || sum(l.amount_cents)::text || ', base_amount_cents sum ' || sum(l.base_amount_cents)::text
    from public.transaction_lines l
   where l.is_postable
   group by l.workspace_id, l.transaction_id
  having sum(l.amount_cents) <> 0 or sum(l.base_amount_cents) <> 0
  union all
  select l.workspace_id, l.transaction_id, l.line_idx, 'invalid_date', l.book_date
    from public.transaction_lines l
   where not public.lf_is_real_date(l.book_date)
  union all
  select l.workspace_id, l.transaction_id, l.line_idx, 'unknown_currency', l.currency
    from public.transaction_lines l
   where not public.lf_is_known_currency(l.currency)
  union all
  select l.workspace_id, l.transaction_id, l.line_idx, 'invalid_exchange_rate', l.exchange_rate::text
    from public.transaction_lines l
   where l.exchange_rate is null or l.exchange_rate <= 0
  union all
  select l.workspace_id, l.transaction_id, l.line_idx, 'blank_company', 'company_id is blank'
    from public.transaction_lines l
   where l.company_id is not null and btrim(l.company_id) = ''
$$;

revoke execute on function public.lf_f0_preflight()
  from public, anon, authenticated, service_role, lf_sandbox;
