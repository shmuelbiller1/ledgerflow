-- #1094 changed two migrations that had already run (20261021010000, 20261122070000). Editing an applied
-- migration does not change a live database, so this migration applies the same corrections there.
-- Every statement is safe to run on a database that already has them (a fresh database built from the
-- edited files, or a second run).
--
-- 1. `invoices` is server-only (settlement moved to the server in 20261111120000, F-03): its browser
--    allowlist must stay empty. The original 20261122070000 added `unitCostMicroCents` to it.
update public.lf_rules
set allowed_keys = array_remove(coalesce(allowed_keys, '{}'), 'unitCostMicroCents')
where table_name = 'invoices';

-- 2. `inventory` is client-writable; the exact micro-cent cost joins its allowlist (INV-02) ...
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['unitCostMicroCents']
where table_name = 'inventory'
  and not ('unitCostMicroCents' = any(coalesce(allowed_keys, '{}')));

-- 3. ... and, like `unitCostCents`, the browser may not change it while stock is on hand: only the
--    server's revaluation (which posts the change in value to the Inventory account) may (ISS-130).
create or replace function public.lf_inventory_cost_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if not public.lf_is_client() then
    return new;
  end if;
  if coalesce((old.data->>'quantityAtHand')::numeric, 0) > 0
     and ((old.data->'unitCostCents') is distinct from (new.data->'unitCostCents')
          or (old.data->'unitCostMicroCents') is distinct from (new.data->'unitCostMicroCents')) then
    raise exception 'The cost of stock on hand changes only through a revaluation (Inventory → Revalue)'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists lf_inventory_cost_guard on public.inventory;
create trigger lf_inventory_cost_guard before update on public.inventory
  for each row execute function public.lf_inventory_cost_guard();
