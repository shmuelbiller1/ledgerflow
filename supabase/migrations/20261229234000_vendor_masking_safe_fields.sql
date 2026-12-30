-- Two custom-field names were masked as if they were bank/tax identifiers:
-- `transitTime` (a delivery time, in days) matched the bare `transit` routing token, and
-- `taxRateCode` (which rate applies) matched the tax pattern that allows any words between
-- `tax` and `code`. A transit field is bank detail only with a number/code suffix
-- (`transitNumber`, `bankTransit` stay protected), and a rate code is never a tax identifier.

create or replace function private.lf_is_bank_detail_field(p_name text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select
    coalesce(p_name, '') ~* '(bank|iban|bban|swift|account.?(number|no$)|routing|sort.?code|transit.?number|branch.?code|clearing.?code|direct.?deposit|stripe.?connect)'
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(bank|iban|bban|swift|bic|aba|bsb|ifsc|clabe|nuban|micr|sepa|ach|wire|routing|sort_?code|branch_?code|clearing_?code|direct_?deposit|checking|savings|payout|stripe_?connect|rib|cbu|cvu|pix_?key|upi_?id)(_|$|[0-9])'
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
    or (private.lf_normalize_field_name(p_name) ~* '(^|_)(tax|vat|gst|hst|qst|pst|tva|fiscal|irs|hmrc|w9|w_?8|w_?8_?ben|1099|business|dealer|company|corporate|registration|employer|national|identity|passport|personal|citizen|hp|tz|cr|bn|ss)(_[a-z0-9]+){0,3}_(id|no|nr|num|number|code|ref|reference|key|pin)([0-9]*)(_|$)'
        and private.lf_normalize_field_name(p_name) !~* '(^|_)(tax|vat|gst|hst|qst|pst|tva|fiscal)_rate_(id|no|nr|num|number|code|ref|reference|key|pin)([0-9]*)(_|$)')
    or private.lf_normalize_field_name(p_name) ~* '(^|_)(org|id|identity)_?(no|nr|num|number)([0-9]*)(_|$)'
$$;

revoke all on function private.lf_is_bank_detail_field(text) from public, anon;
revoke all on function private.lf_is_tax_number_field(text) from public, anon;
grant execute on function private.lf_is_bank_detail_field(text) to authenticated;
grant execute on function private.lf_is_tax_number_field(text) to authenticated;
