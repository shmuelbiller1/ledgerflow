-- ANY-7 (#1319): a label value in `dimensionNodes` may carry `defaultCurrency`, the currency a new document with that
-- value starts in. Every field of `DimensionNode` must be in `public.lf_rules.allowed_keys` so the row trigger never
-- refuses saving it. Changes no saved row. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['defaultCurrency']
where table_name = 'dimensionNodes'
  and not ('defaultCurrency' = any(coalesce(allowed_keys, '{}')));
