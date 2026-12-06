-- BF-05 phase 1: a Location value in `dimensionNodes` may carry `consignment` (`{ kind: 'at-customer', customerId }`)
-- through `workspace.dimensionnode` / `workspace.dimensionnodes`. Every field of `DimensionNode` must be in
-- `public.lf_rules.allowed_keys` so the row trigger never refuses saving a consignee location. Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['consignment']
where table_name = 'dimensionNodes'
  and not ('consignment' = any(coalesce(allowed_keys, '{}')));
