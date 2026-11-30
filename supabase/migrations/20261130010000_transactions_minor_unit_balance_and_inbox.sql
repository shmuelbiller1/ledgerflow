-- Issue #1073 §1A & §3 (INT-1):
-- 1. Defence-in-depth minor-unit balance enforcement on `public.transactions` / `sandbox.transactions`:
--    - Closes the `deletedAt: ""` postable-row bypass in `lf_enforce_balanced_ledger()` and aligns
--      `metadata.isYearEndClose` with `isPostable` in `src/lib/txFilters.ts`.
--    - Aligns foreign-currency conversion with `CUR-1` (`src/lib/currencyMinorUnits.ts` / `settleHomeCurrency`):
--      applies `10^(digits(homeCurrency) - digits(txCurrency))` minor-unit scaling on foreign lines (`rate <> 1`)
--      and persists settled `baseAmountCents` whenever currency exponents differ.
-- 2. Durable inbound webhook deduplication & claim table `public."integrationInboxEvents"` (`INT-1`),
--    strictly server-only under RLS with canonical `(workspace_id, provider, connectionId, externalEventId)` uniqueness.

create or replace function public.lf_currency_digits(p_currency text)
returns int
language sql
immutable
set search_path = public
as $$
  select case upper(btrim(coalesce(p_currency, '')))
    when '' then 2
    when 'BHD' then 3
    when 'IQD' then 3
    when 'JOD' then 3
    when 'KWD' then 3
    when 'LYD' then 3
    when 'OMR' then 3
    when 'TND' then 3
    when 'CLF' then 4
    when 'UYW' then 4
    when 'BIF' then 0
    when 'CLP' then 0
    when 'DJF' then 0
    when 'GNF' then 0
    when 'ISK' then 0
    when 'JPY' then 0
    when 'KMF' then 0
    when 'KRW' then 0
    when 'PYG' then 0
    when 'RWF' then 0
    when 'UGX' then 0
    when 'UYI' then 0
    when 'VND' then 0
    when 'VUV' then 0
    when 'XAF' then 0
    when 'XOF' then 0
    when 'XPF' then 0
    else 2
  end;
$$;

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
  -- conversion is ordinary Math.round-style whole-cent rounding, and a small residual at one foreign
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
    base_value := floor(amt_cents::numeric * line_rate + 0.5)::bigint;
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

-- INT-1 (#1073 §3): Durable inbound webhook inbox for `/api/webhooks/:provider`.
create table public."integrationInboxEvents" (
  id text primary key
    check (char_length(id) between 1 and 600 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists "integrationInboxEvents_canonical_uniq"
  on public."integrationInboxEvents" (
    workspace_id,
    (data->>'provider'),
    (data->>'connectionId'),
    (data->>'externalEventId')
  );
create index if not exists "integrationInboxEvents_status_idx"
  on public."integrationInboxEvents" ((data->>'status'), (data->>'receivedAt') desc);
create index if not exists "integrationInboxEvents_ws_provider_idx"
  on public."integrationInboxEvents" (workspace_id, (data->>'provider'), (data->>'receivedAt') desc);
alter table public."integrationInboxEvents" enable row level security;

insert into public.lf_rules (table_name, allowed_keys) values
  ('integrationInboxEvents', '{}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
begin
  drop trigger if exists lf_guard on public."integrationInboxEvents";
  create trigger lf_guard before insert or update or delete on public."integrationInboxEvents"
    for each row execute function public.lf_guard();
  drop policy if exists two_step_login on public."integrationInboxEvents";
  create policy two_step_login on public."integrationInboxEvents" as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
  revoke all on public."integrationInboxEvents" from public, anon, authenticated;
  call sandbox.install_overlay('integrationInboxEvents');
end $$;
