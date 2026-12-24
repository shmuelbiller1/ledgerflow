-- #1335 C6: the read-only snapshot scripts/grant-migration-report.mjs reads. One SELECT; it writes nothing.
-- It holds ids, plans, access flags and dates. No names, emails, amounts, tax numbers or audit wording leave the
-- database: an audit row says only that tester access was mentioned, and a Stripe id only that there is one.
-- Run it in the SQL editor, save the one value it returns as snapshot.json, then:
--   node scripts/grant-migration-report.mjs snapshot.json
select jsonb_build_object(
  'workspaces', coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', w.id,
      'uid', w.data->'uid',
      'roles', (select jsonb_object_agg(r.key, r.value) from jsonb_each(case when jsonb_typeof(w.data->'roles') = 'object' then w.data->'roles' else '{}'::jsonb end) r where r.value = '"owner"'::jsonb),
      'plan', w.data->'plan',
      'bypassBilling', w.data->'bypassBilling',
      'legacyBypassBilling', w.data->'legacyBypassBilling',
      'bypassBillingGrantId', w.data->'bypassBillingGrantId',
      'bypassBillingUntil', w.data->'bypassBillingUntil',
      'planBeforeGrant', w.data->'planBeforeGrant',
      'stripeSubscriptionId', case when coalesce(w.data->>'stripeSubscriptionId', '') <> '' then to_jsonb('recorded'::text) end,
      'subscriptionStatus', w.data->'subscriptionStatus',
      'subscriptionPlan', w.data->'subscriptionPlan'
    )) order by w.id) from public.workspaces w), '[]'::jsonb),
  'platformGrants', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id, 'uid', g.data->'uid', 'kind', g.data->'kind', 'level', g.data->'level', 'scope', g.data->'scope',
      'workspaceIds', g.data->'workspaceIds', 'status', g.data->'status', 'grantedAt', g.data->'grantedAt', 'expiresAt', g.data->'expiresAt'
    ) order by g.id) from public."platformGrants" g), '[]'::jsonb),
  'auditLogs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'action', a.data->'action', 'entityId', a.data->'entityId',
      'details', jsonb_build_object('description', 'tester')
    ) order by a.id) from public."auditLogs" a
    where a.data->>'action' = 'ADMIN_ACCESS_GIVEN' and a.data->'details'->>'description' ~* 'tester'), '[]'::jsonb)
) as snapshot;
