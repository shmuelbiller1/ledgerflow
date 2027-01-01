-- F-7 (#2086): a journal expense line may name a vendor. The database keeps the same two rules the
-- hand-entry doors answer in words: the vendor must exist in these books, and only an expense line
-- may name one. Replaces public.lf_transactions_ledger_integrity() with the vendor checks added.
create or replace function public.lf_transactions_ledger_integrity() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  st text := coalesce(new.data->>'status', '');
  tx_type text := coalesce(new.data->>'type', '');
  ws text := coalesce(new.workspace_id, new.data->>'workspaceId', '');
  ln jsonb;
  acct_id text;
  amt_text text;
  total_cents bigint := 0;
  line_count int;
  has_workspace_chart boolean := false;
  line_vendor text;
  acct_expense boolean;
begin
  if tg_table_schema = 'public' and not public.lf_is_client()
     and current_setting('lf.allow_corrupt_fixture', true) = 'on' then
    return new;
  end if;

  -- Non-postable entries (matching isPostable in src/lib/txFilters.ts) do not affect the Trial Balance
  if st in ('draft', 'void', 'failed') then
    return new;
  end if;
  if new.data ? 'deletedAt'
     and new.data->'deletedAt' <> 'null'::jsonb
     and coalesce(new.data->>'deletedAt', '') <> '' then
    return new;
  end if;
  if coalesce((new.data->'metadata'->>'isYearEndClose')::boolean, false) then
    return new;
  end if;
  if coalesce((new.data->'metadata'->>'isGhost')::boolean, false)
     or tx_type = 'forecast'
     or new.id like 'ghost-%'
     or ws in ('simulation', 'ghost-workspace') then
    return new;
  end if;

  if ws = '' then
    raise exception 'Posted transaction % must belong to a workspace', new.id
      using errcode = '23514';
  end if;

  -- Header-only / uncategorized entries with 0 journal lines contribute 0 debit and 0 credit
  if not (new.data ? 'lines') or new.data->'lines' = 'null'::jsonb then
    return new;
  end if;
  if jsonb_typeof(new.data->'lines') is distinct from 'array' then
    raise exception 'Posted transaction % must carry a lines array', new.id
      using errcode = '23514';
  end if;

  line_count := jsonb_array_length(new.data->'lines');
  if line_count = 0 then
    return new;
  end if;
  if line_count < 2 then
    raise exception 'Posted transaction % must have at least 2 journal lines (got %)', new.id, line_count
      using errcode = '23514';
  end if;

  has_workspace_chart := case when tg_table_schema = 'sandbox' then exists (
    select 1 from sandbox_read."chartAccounts" c where c.workspace_id = ws
  ) else exists (
    select 1 from public."chartAccounts" c where c.workspace_id = ws
  ) end;

  for ln in select value from jsonb_array_elements(new.data->'lines') loop
    acct_id := coalesce(ln->>'accountId', '');
    if acct_id = '' then
      raise exception 'Posted transaction % contains a line without accountId', new.id
        using errcode = '23503';
    end if;
    if has_workspace_chart then
      if not (case when tg_table_schema = 'sandbox' then exists (
        select 1 from sandbox_read."chartAccounts" c where c.id = acct_id and c.workspace_id = ws
      ) else exists (
        select 1 from public."chartAccounts" c where c.id = acct_id and c.workspace_id = ws
      ) end) then
        raise exception 'Posted transaction % references unknown or foreign chartAccount "%"', new.id, acct_id
          using errcode = '23503';
      end if;
    end if;

    amt_text := coalesce(ln->>'amountCents', '');
    if amt_text !~ '^-?[0-9]+$' then
      raise exception 'Posted transaction % line on account "%" must have integer amountCents', new.id, acct_id
        using errcode = '23514';
    end if;
    total_cents := total_cents + (amt_text::bigint);

    -- F-7 (#2086): a vendor id, when named, sits on an expense line and exists in this workspace.
    line_vendor := btrim(coalesce(ln->>'vendorId', ''));
    if line_vendor <> '' then
      acct_expense := false;
      if tg_table_schema = 'sandbox' then
        select coalesce(bool_or(lower(coalesce(c.data->>'type', '')) in ('expense', 'cost_of_goods', 'cogs')), false)
          into acct_expense from sandbox_read."chartAccounts" c where c.id = acct_id and c.workspace_id = ws;
      else
        select coalesce(bool_or(lower(coalesce(c.data->>'type', '')) in ('expense', 'cost_of_goods', 'cogs')), false)
          into acct_expense from public."chartAccounts" c where c.id = acct_id and c.workspace_id = ws;
      end if;
      if not acct_expense then
        raise exception 'Posted transaction % line on account "%" names a vendor, but that account is not an expense account', new.id, acct_id
          using errcode = '23514';
      end if;
      if not (case when tg_table_schema = 'sandbox' then exists (
        select 1 from sandbox_read."vendors" v where v.id = line_vendor and v.workspace_id = ws
      ) else exists (
        select 1 from public."vendors" v where v.id = line_vendor and v.workspace_id = ws
      ) end) then
        raise exception 'Posted transaction % line names vendor "%", which does not exist in this workspace', new.id, line_vendor
          using errcode = '23503';
      end if;
    end if;
  end loop;

  if total_cents <> 0 then
    raise exception 'Unbalanced transaction %: signed line amounts sum to % cents (must equal 0)', new.id, total_cents
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke execute on function public.lf_transactions_ledger_integrity() from public, anon, authenticated;
