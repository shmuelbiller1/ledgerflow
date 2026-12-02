-- CUR-4 (AI #1 review of #1089): the `transaction_lines` projection converted a foreign line that has no
-- `baseAmountCents` with the bare rate (`amount × rate`). Amounts are minor units and a rate is quoted per
-- major unit, so an entry in a currency with other decimals than the books' must convert by
-- `rate × 10^(books digits − entry digits)` — the CUR-1 rule that `lf_enforce_balanced_ledger()` and
-- `settleHomeCurrency` (src/lib/txFilters.ts) / `minorUnitRate` (src/lib/currencyMinorUnits.ts) already use:
--   EUR 10.00 (1000 cents) at 150 in JPY books → 1500 yen (was 150000, 100× off);
--   USD books with a EUR line → unchanged;
--   EUR 10.00 at 3.3 in KWD books → 33000 fils (was 3300, 10× off).
-- Rate-1 lines are already in the books' currency and are never shifted (same rule as the trigger and TS).
-- Nothing displays `base_amount_cents` yet (the restore balance check only sums it), so this fixes the
-- projection before any report reads it. The previous migration is not edited (it has already run);
-- this one replaces the functions in place and re-runs the backfill. Safe to run twice.

-- The real extraction, given the books' currency. Pure: the result depends only on its arguments.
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
  entry_project text;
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
  entry_project := coalesce(
    nullif(btrim(data->>'projectId'), ''),
    nullif(btrim(data->>'project'), '')
  );
  if jsonb_typeof(data->'dimensions') = 'object' then
    entry_dims := data->'dimensions';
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

      line_dims := entry_dims;
      if jsonb_typeof(elem->'dimensions') = 'object' then
        line_dims := line_dims || (elem->'dimensions');
      end if;
      if nullif(btrim(elem->>'class'), '') is not null and not (line_dims ? 'class') then
        line_dims := line_dims || jsonb_build_object('class', btrim(elem->>'class'));
      end if;
      if nullif(btrim(elem->>'location'), '') is not null and not (line_dims ? 'location') then
        line_dims := line_dims || jsonb_build_object('location', btrim(elem->>'location'));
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
      project_id := coalesce(
        nullif(btrim(elem->>'projectId'), ''),
        nullif(btrim(elem->>'project'), ''),
        entry_project
      );
      dimensions := line_dims;
      return next;
    end if;
    idx := idx + 1;
  end loop;
end;
$$;

revoke execute on function public.lf_extract_transaction_lines_in(text, text, jsonb, text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- The books' currency of a live workspace (USD for an old workspace with none set).
create or replace function public.lf_workspace_books_currency(ws text)
returns text
language sql stable set search_path = ''
as $$
  select coalesce(
    (select nullif(btrim(w.data->>'currency'), '') from public.workspaces w where w.id = ws limit 1),
    'USD'
  )
$$;

revoke execute on function public.lf_workspace_books_currency(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- The original three-argument entry point keeps its signature for any caller, now reading the books'
-- currency. It reads a table, so it is `stable`, no longer `immutable`.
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
  dimensions jsonb
)
language sql stable set search_path = ''
as $$
  select * from public.lf_extract_transaction_lines_in(tx_id, ws, data, public.lf_workspace_books_currency(ws))
$$;

revoke execute on function public.lf_extract_transaction_lines(text, text, jsonb)
  from public, anon, authenticated, service_role, lf_sandbox;

-- The trigger reads the books' currency where the balance trigger does: the sandbox's own view of the
-- workspace for a sandbox row, the live workspace otherwise.
create or replace function public.lf_sync_transaction_lines()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_ws text;
  new_ws text;
  books text;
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
        from sandbox_read.workspaces w
       where w.id = new_ws
       limit 1;
      books := coalesce(books, public.lf_workspace_books_currency(new_ws));
      insert into sandbox.transaction_lines (
        sandbox_id, workspace_id, transaction_id, line_idx, book_date, is_postable,
        account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
      )
      select
        new.sandbox_id, p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
        p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
      from public.lf_extract_transaction_lines_in(new.id, new_ws, new.data, books) p;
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
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public.lf_extract_transaction_lines_in(new.id, new_ws, new.data, public.lf_workspace_books_currency(new_ws)) p;
  end if;

  return null;
end;
$$;

revoke execute on function public.lf_sync_transaction_lines()
  from public, anon, authenticated, service_role, lf_sandbox;

-- Rebuild: the books' currency is read once per workspace through the join, not once per entry.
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
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public."transactions" t
    left join public.workspaces w
      on w.id = coalesce(t.workspace_id, t.data->>'workspaceId', '')
    cross join lateral public.lf_extract_transaction_lines_in(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data,
      coalesce(nullif(btrim(w.data->>'currency'), ''), 'USD')
    ) p;
    select count(*) into projected_count from public.transaction_lines;
  else
    delete from public.transaction_lines where workspace_id = target_ws;
    insert into public.transaction_lines (
      workspace_id, transaction_id, line_idx, book_date, is_postable,
      account_id, amount_cents, base_amount_cents, party_id, project_id, dimensions
    )
    select
      p.workspace_id, p.transaction_id, p.line_idx, p.book_date, p.is_postable,
      p.account_id, p.amount_cents, p.base_amount_cents, p.party_id, p.project_id, p.dimensions
    from public."transactions" t
    cross join lateral public.lf_extract_transaction_lines_in(
      t.id,
      coalesce(t.workspace_id, t.data->>'workspaceId', ''),
      t.data,
      public.lf_workspace_books_currency(target_ws)
    ) p
    where t.workspace_id = target_ws;
    select count(*) into projected_count from public.transaction_lines where workspace_id = target_ws;
  end if;
  return projected_count;
end;
$$;

revoke execute on function public.lf_rebuild_workspace_transaction_lines(text)
  from public, anon, authenticated, service_role, lf_sandbox;

-- Re-project every existing entry with the corrected conversion.
select public.lf_rebuild_workspace_transaction_lines(null);
