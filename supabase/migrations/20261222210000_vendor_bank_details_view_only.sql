-- #1029: a view-only member could read a vendor's full bank account number straight from the database; the screen only
-- hid it. Full vendor rows are now for the people who may change them (owner, accountant, bookkeeper). A view-only
-- member reads the same vendors from "vendorDirectory", where the account number is reduced to its last four characters.
-- Safe to run twice.

create or replace function private.lf_vendor_directory_data(p_data jsonb) returns jsonb
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  shown jsonb := p_data - 'bankDetails' - 'metadata';
  bank jsonb := p_data->'bankDetails';
  meta jsonb := p_data->'metadata';
  digits text;
  field text;
begin
  if jsonb_typeof(bank) = 'object' then
    digits := regexp_replace(coalesce(bank->>'accountNumber', ''), '[\s-]', '', 'g');
    bank := bank - 'accountNumber';
    if digits <> '' then
      -- a short number would be given away by its last four characters
      bank := bank || jsonb_build_object('accountNumberEnding', case when length(digits) > 6 then right(digits, 4) else '' end);
    end if;
    shown := shown || jsonb_build_object('bankDetails', bank);
  end if;
  if jsonb_typeof(meta) = 'object' then
    -- an import can put anything in metadata: what is named like a bank detail stays with the writers
    for field in select jsonb_object_keys(meta) loop
      if field ~* '(bank|iban|account.?(number|no$)|routing|sort.?code|swift)' then meta := meta - field; end if;
    end loop;
    shown := shown || jsonb_build_object('metadata', meta);
  end if;
  return shown;
end $$;
revoke all on function private.lf_vendor_directory_data(jsonb) from public;
grant execute on function private.lf_vendor_directory_data(jsonb) to authenticated;

-- The view reads the table as its owner, so it repeats the table's own rules: membership and two-step sign-in.
create or replace view public."vendorDirectory" with (security_barrier = true) as
  select v.id, private.lf_vendor_directory_data(v.data) as data, v.workspace_id, v.created_at, v.updated_at
  from public.vendors v
  -- a role in the workspace is what lf_is_member asks for, without its slower second call on every row
  where private.lf_ws_role(v.workspace_id) is not null and (select private.lf_mfa_ok());
-- A simple view accepts writes, and those would skip the table's rules: reading is all it allows.
revoke all on public."vendorDirectory" from public, anon, authenticated;
grant select on public."vendorDirectory" to authenticated;

drop policy if exists member_read on public.vendors;
drop policy if exists vendor_read on public.vendors;
create policy vendor_read on public.vendors for select to authenticated
  -- the admin check runs once per statement; lf_can_write would repeat it for every row
  using ((select public.lf_is_platform_admin()) or private.lf_ws_role(workspace_id) in ('owner', 'accountant', 'bookkeeper'));
