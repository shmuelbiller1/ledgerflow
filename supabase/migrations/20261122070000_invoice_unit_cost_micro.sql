-- INV-02: an invoice line can carry a cost snapshot at micro-cent precision
-- (`unitCostMicroCents`, when the cost was carried exactly). Settlement moved to the
-- server (20261111120000), so `invoices` is server-only: its allowlist stays '{}' (F-03).
-- The key is written only by server code, so it must not enter the browser allowlist.

-- The same micro-cent cost snapshot is stored on inventory items (the moving-average
-- cost at micro-cent precision, INV-02). `inventory` is client-writable, so the key joins
-- its allowlist — but `lf_inventory_cost_guard` must block a browser change to it on stock
-- on hand, exactly as it does for `unitCostCents` (see 20261021010000).
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['unitCostMicroCents']
where table_name = 'inventory';
