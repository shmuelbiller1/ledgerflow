-- The workspace's own plan, as Stripe tells the server (src/server/services/subscriptionLifecycleService.ts):
-- the subscription's status, the date a cancelled plan ends, the end of the paid month and the last renewal.
-- Also `lastDowngradedAt`, which the cancel webhook has written since September but the guard never listed,
-- so a workspace whose plan had ended could no longer be saved by its owner ("Field ... is not allowed").
-- Set only by the server: allowed so the workspace can still be saved, and unchangeable by users.
-- A name already listed is harmless (the guard tests `= any`); running this twice only repeats names.

update public.lf_rules
set allowed_keys = allowed_keys || array['subscriptionStatus', 'planEndsAt', 'currentPeriodEnd', 'lastRenewedAt', 'lastDowngradedAt'],
    immutable_keys = immutable_keys || array['subscriptionStatus', 'planEndsAt', 'currentPeriodEnd', 'lastRenewedAt', 'lastDowngradedAt']
where table_name = 'workspaces';
