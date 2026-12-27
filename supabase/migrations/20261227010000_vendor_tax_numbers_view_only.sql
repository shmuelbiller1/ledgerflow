-- #1029 (owner, 27 Dec): a view-only member sees the last four characters of a supplier's tax number, as with the bank
-- account number (20261222210000). The value keeps its place in "vendorDirectory", so a screen still knows a number is
-- recorded; the full number stays with the people who may change the supplier. Safe to run twice.

-- What the screens show too (maskRecordedTaxId in src/lib/vendorTaxRecords.ts). A short number is not shown at all.
create or replace function private.lf_masked_tax_number(p_value jsonb) returns jsonb
language sql immutable parallel safe set search_path = '' as $$
  select case
    when p_value is null or jsonb_typeof(p_value) = 'null' then p_value
    when jsonb_typeof(p_value) not in ('string', 'number') then to_jsonb('••••'::text)
    when btrim(p_value #>> '{}') = '' then p_value
    when length(regexp_replace(p_value #>> '{}', '[^[:alnum:]]', '', 'g')) > 6
      then to_jsonb('••••' || right(regexp_replace(p_value #>> '{}', '[^[:alnum:]]', '', 'g'), 4))
    else to_jsonb('••••'::text)
  end
$$;

create or replace function private.lf_is_tax_number_field(p_name text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select p_name ~* '^(ein|ssn|tin|itin|gstin|abn|nif|cif|siret|siren|pan|((supplier|vendor|seller)[ _-]?)?(tax|vat|gst|business|dealer|company|registration|employer|national|social[ _-]?security)([ _-]?(payer|reg|registration|identification|identity))?[ _-]?(id|no|nr|num|number|code))$'
$$;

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
  for field in select jsonb_object_keys(shown) loop
    if private.lf_is_tax_number_field(field) then shown := shown || jsonb_build_object(field, private.lf_masked_tax_number(shown->field)); end if;
  end loop;
  if jsonb_typeof(meta) = 'object' then
    -- an import can put anything in metadata: what is named like a bank detail stays with the writers
    for field in select jsonb_object_keys(meta) loop
      if field ~* '(bank|iban|account.?(number|no$)|routing|sort.?code|swift)' then meta := meta - field;
      elsif private.lf_is_tax_number_field(field) then meta := meta || jsonb_build_object(field, private.lf_masked_tax_number(meta->field)); end if;
    end loop;
    shown := shown || jsonb_build_object('metadata', meta);
  end if;
  return shown;
end $$;

revoke all on function private.lf_masked_tax_number(jsonb) from public;
revoke all on function private.lf_is_tax_number_field(text) from public;
revoke all on function private.lf_vendor_directory_data(jsonb) from public;
grant execute on function private.lf_masked_tax_number(jsonb) to authenticated;
grant execute on function private.lf_is_tax_number_field(text) to authenticated;
grant execute on function private.lf_vendor_directory_data(jsonb) to authenticated;
