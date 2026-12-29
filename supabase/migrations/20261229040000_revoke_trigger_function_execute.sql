-- AI #21: these trigger functions are invoked only by their table triggers, never directly as SQL.
-- Revoke direct EXECUTE from API roles while keeping the triggers working (trigger invocation does not
-- require the invoking role to hold EXECUTE on the trigger function).
revoke execute on function public.lf_inventory_cost_guard() from public, anon, authenticated;
revoke execute on function public.lf_rma_guard() from public, anon, authenticated;
revoke execute on function public.lf_warranty_guard() from public, anon, authenticated;
