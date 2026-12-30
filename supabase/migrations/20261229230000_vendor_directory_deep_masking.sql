-- Mask vendor tax and bank detail fields at every nesting depth in public."vendorDirectory",
-- including alternate field names inside metadata and nested objects/arrays. Safe to run twice.

create or replace function private.lf_normalize_field_name(p_name text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(
    lower(
      regexp_replace(
        regexp_replace(
          regexp_replace(coalesce(p_name, ''), '([[:upper:]]+)([[:upper:]][[:lower:]])', '\1_\2', 'g'),
          '([[:lower:]0-9])([[:upper:]])', '\1_\2', 'g'
        ),
        '[^[:alnum:]]+', '_', 'g'
      )
    ),
    '_'
  )
$$;

create or replace function private.lf_is_bank_detail_field(p_name text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select
    coalesce(p_name, '') ~* '(bank|iban|bban|swift|account.?(number|no$)|routing|sort.?code|transit.?number|branch.?code|clearing.?code|direct.?deposit|stripe.?connect)'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(bank|iban|bban|swift|bic|aba|bsb|ifsc|clabe|nuban|micr|sepa|ach|wire|routing|sort_?code|transit|branch_?code|clearing_?code|direct_?deposit|checking|savings|payout|stripe_?connect|rib|cbu|cvu|pix_?key|upi_?id)(_|$|[0-9])'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(institution|branch|transit|clearing)_?(no|nr|num|number|code)(_|$|[0-9])'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(account|acct)_?(no|nr|num|number|ending|iban|routing|swift|bic|wire|ach|bank|code|details)(_|$|[0-9])'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(bank|payment|remittance|beneficiary|settlement|disbursement)_?(account|acct|bank|iban|no|nr|num|number|routing|code|wire|ach|details|info)(_|$|[0-9])'
$$;

create or replace function private.lf_is_tax_number_field(p_name text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select
    coalesce(p_name, '') ~* '^(ein|fein|ssn|tin|itin|ftin|ptin|gstin|abn|tfn|ird|nif|cif|siret|siren|pan|kvk|btw|utr|crn|nino|eori|cvr|nip|regon|pesel|rfc|curp|cnpj|cpf|cuit|cuil|rut|ruc|nit|uen|trn|((supplier|vendor|seller|payee|merchant|contractor|business|company|corporate)[ _-]?)?(tax|vat|gst|hst|qst|pst|tva|fiscal|irs|hmrc|w9|w[ _-]?8([ _-]?ben)?|1099|business|dealer|company|corporate|registration|employer|national|identity|passport|personal|citizen|social[ _-]?security)([ _-]?(payer|file|reg|registration|identification|identity))?[ _-]?(id|no|nr|num|number|code|ref|reference|key|pin)[0-9]*)$'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(ein|fein|ssn|tin|itin|ftin|ptin|gstin|abn|tfn|ird|nif|cif|siret|siren|pan|kvk|btw|utr|crn|nino|eori|cvr|nip|regon|pesel|rfc|curp|cnpj|cpf|cuit|cuil|rut|ruc|nit|uen|trn|vat_?id|ust_?id|ust_?id_?nr|steuernummer|steuer_?id|partita_?iva|codice_?fiscale|osek|osek_?morshe|mispar_?osek|het_?pe|teudat_?zehut|social_?security|taxpayer|tax_?file)(_|$|[0-9])'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(tax|vat|gst|hst|qst|pst|tva|fiscal|irs|hmrc|w9|w_?8|w_?8_?ben|1099|business|dealer|company|corporate|registration|employer|national|identity|passport|personal|citizen|social_?security)(_?(payer|file|reg|registration|identification|identity))?_?(id|no|nr|num|number|code|ref|reference|key|pin)([0-9]*)(_|$)'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(tax|vat|gst|hst|qst|pst|tva|fiscal|irs|hmrc|w9|w_?8|w_?8_?ben|1099|business|dealer|company|corporate|registration|employer|national|identity|passport|personal|citizen|hp|tz|cr|bn|ss)(_[a-z0-9]+){0,3}_(id|no|nr|num|number|code|ref|reference|key|pin)([0-9]*)(_|$)'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(org|id|identity)_?(no|nr|num|number)([0-9]*)(_|$)'
$$;

create or replace function private.lf_mask_vendor_json(p_value jsonb, p_depth integer default 0, p_parent text default '') returns jsonb
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  v_type text := jsonb_typeof(p_value);
  v_out jsonb := '{}'::jsonb;
  v_field text;
  v_val jsonb;
  v_norm text;
  v_path text;
  v_next_parent text;
begin
  if p_value is null or v_type is null then
    return p_value;
  end if;
  if p_depth > 32 then
    return to_jsonb('••••'::text);
  end if;
  if v_type = 'array' then
    return coalesce(
      (select jsonb_agg(private.lf_mask_vendor_json(elem, p_depth + 1, p_parent))
       from jsonb_array_elements(p_value) as elem),
      '[]'::jsonb
    );
  end if;
  if v_type <> 'object' then
    return p_value;
  end if;
  for v_field, v_val in select key, value from jsonb_each(p_value) loop
    v_norm := private.lf_normalize_field_name(v_field);
    v_path := case when p_parent <> '' and v_norm <> '' then p_parent || '_' || v_norm else v_norm end;
    if private.lf_is_bank_detail_field(v_field)
      or (p_parent <> '' and private.lf_is_bank_detail_field(v_path)) then
      continue;
    elsif private.lf_is_tax_number_field(v_field)
      or (p_parent <> '' and private.lf_is_tax_number_field(v_path))
      or (v_norm ~* '^(vat|gst|hst|qst|pst|tva|w9|w_?8|w_?8_?ben)$' and jsonb_typeof(v_val) in ('string', 'number')) then
      v_out := v_out || jsonb_build_object(v_field, private.lf_masked_tax_number(v_val));
    elsif jsonb_typeof(v_val) in ('object', 'array') then
      v_next_parent := case
        when v_norm in ('metadata', 'custom_fields', 'extra', 'extras', 'items', 'entries', 'records', 'list', 'data') then ''
        when p_parent <> '' and length(p_parent) < 40 and v_norm <> '' then p_parent || '_' || v_norm
        else v_norm
      end;
      v_out := v_out || jsonb_build_object(v_field, private.lf_mask_vendor_json(v_val, p_depth + 1, v_next_parent));
    else
      v_out := v_out || jsonb_build_object(v_field, v_val);
    end if;
  end loop;
  return v_out;
end $$;

create or replace function private.lf_vendor_directory_data(p_data jsonb) returns jsonb
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  shown jsonb;
  bank jsonb;
  clean_bank jsonb;
  digits text;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    return p_data;
  end if;
  shown := private.lf_mask_vendor_json(p_data - 'bankDetails', 0, '');
  bank := p_data->'bankDetails';
  if jsonb_typeof(bank) = 'object' then
    digits := regexp_replace(coalesce(bank->>'accountNumber', ''), '[\s-]', '', 'g');
    clean_bank := private.lf_mask_vendor_json(bank - 'accountName' - 'routingCode' - 'accountNumber', 1, '');
    if bank ? 'accountName' and jsonb_typeof(bank->'accountName') = 'string' then
      clean_bank := clean_bank || jsonb_build_object('accountName', bank->'accountName');
    end if;
    if bank ? 'routingCode' and jsonb_typeof(bank->'routingCode') = 'string' then
      clean_bank := clean_bank || jsonb_build_object('routingCode', bank->'routingCode');
    end if;
    if digits <> '' then
      -- a short number would be given away by its last four characters
      clean_bank := clean_bank || jsonb_build_object('accountNumberEnding', case when length(digits) > 6 then right(digits, 4) else '' end);
    end if;
    shown := shown || jsonb_build_object('bankDetails', clean_bank);
  end if;
  return shown;
end $$;

revoke all on function private.lf_normalize_field_name(text) from public, anon;
revoke all on function private.lf_is_bank_detail_field(text) from public, anon;
revoke all on function private.lf_is_tax_number_field(text) from public, anon;
revoke all on function private.lf_mask_vendor_json(jsonb, integer, text) from public, anon;
revoke all on function private.lf_vendor_directory_data(jsonb) from public, anon;
grant execute on function private.lf_normalize_field_name(text) to authenticated;
grant execute on function private.lf_is_bank_detail_field(text) to authenticated;
grant execute on function private.lf_is_tax_number_field(text) to authenticated;
grant execute on function private.lf_mask_vendor_json(jsonb, integer, text) to authenticated;
grant execute on function private.lf_vendor_directory_data(jsonb) to authenticated;
