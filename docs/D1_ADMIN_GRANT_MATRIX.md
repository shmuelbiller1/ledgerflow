# D1 admin grant matrix, B4 step-up and B6/C7 retirement (#1335)

_Updated 21 Dec 2026 (PR #1467). One effective-entitlement model: `src/lib/entitlements.ts` and
`src/server/services/platformGrantService.ts`. No price, charge, Stripe mode or production data
change is made here._

## What the PostgreSQL-backed matrix covers

`src/tests/d1-admin-grant-api-matrix.test.ts` starts the real Express app against a disposable
PostgreSQL database (`LF_TEST_DATABASE_URL`) and calls the HTTP routes with signed test JWTs:

- all-owned grant covers existing and future owned workspaces; member-only workspaces stay uncovered;
- selected-workspace grants cover only named owned workspaces and refuse non-owned selections;
- paid Stripe facts are retained through grant create/revoke (no cancellation or overwrite);
- tester grants leave the plan meter unchanged and keep the tester label;
- preview is read-only (zero grants written), reports still-billed workspaces and future coverage;
- signed-out and non-admin callers get 401/403 with no active grant created;
- **B4 step-up:** a stale AAL2 token (`auth_time` 1 hour old) gets `403 ADMIN_STEP_UP_REQUIRED`
  `stale_auth`; a password-only (`aal1`) token gets `mfa_required`; a fresh AAL2 token passes;
  refused calls write no grant and no role change;
- **B3 explicit AI credits:** preview shows before/after credits and the grant month, writes
  nothing; create stores `aiCredits` on the grant, mirrors it into the existing
  `aiCreditsGranted`/`aiCreditsGrantedMonth` meter, and `assistantUsage()` reads the same balance;
  an amount above the safety ceiling is refused with 400; revoke clears the mirror;
- **B6/C7:** `POST /api/v1/admin/give-access` returns `410 LEGACY_GIVE_ACCESS_RETIRED` with the
  canonical replacements and writes no grant, role or plan;
- **B6 plan override:** `POST /api/v1/admin/plan-overrides` sets the audited commercial plan,
  leaves Stripe facts untouched and clears bypass when the override says so.

The suite **fails in CI instead of skipping** when `LF_TEST_DATABASE_URL` is absent
(`GITHUB_ACTIONS`/`CI` guard in the first test). It already runs in the four unit shards, which
have the PostgreSQL service and `LF_TEST_DATABASE_URL`; a dedicated step can run only this matrix:

```bash
# CI step (needs the postgres:17 service and `npm run db:test-setup` first)
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic \
  node scripts/d1-admin-grant-matrix-ci.mjs
```

Local run without a disposable loopback database is intentionally refused by the script; never
point it at a real database.

## B4 admin fresh-auth / MFA step-up

`src/server/services/adminStepUpService.ts` implements the guard applied to sensitive admin writes:

| Route | Guard |
|---|---|
| `POST /api/v1/admin/platform-grants` (incl. explicit AI credits) | `requireAdminStepUp` |
| `POST /api/v1/admin/platform-grants/:grantId/revoke` / `extend` | `requireAdminStepUp` |
| `POST /api/v1/admin/plan-overrides` | `requireAdminStepUp` |
| `POST /api/v1/admin/users/:userId/suspend` / `reactivate` / `revoke-sessions` / `identity/reconcile` | `requireAdminStepUp` |
| `PUT /api/v1/admin/users/:userId` and `/role` | `requireAdminStepUp` |
| `PUT /api/v1/admin/workspaces/:workspaceId`, `/global-config`, `/workspace-defaults` | `requireAdminStepUp` |
| `POST /api/v1/system/recurring/process` | `requireSystemJobOrAdmin`: cron secret OR `requireAdmin` + `requireAdminStepUp` |
| `POST /api/v1/system/telemetry/errors/digest` | `requireSystemJobOrAdmin`: cron secret OR `requireAdmin` + `requireAdminStepUp` |

Policy implemented: AAL2 person session (no API key), latest sign-in time verified and not older
than **900 seconds**; missing/zero or >60 s future sign-in time is refused. Refusal is HTTP 403
with `code: ADMIN_STEP_UP_REQUIRED` and `reason: api_key | mfa_required | stale_auth`.
Read-only preview routes that expose cross-workspace data (grant preview, workspace-default preview, tester reset preview) use the same step-up guard.

**Owner policy decisions still open:** the exact freshness window (15 minutes is the implemented
default), whether every platform admin must enroll MFA (the guard requires AAL2, so an admin
without an authenticator must enroll before sensitive writes), and the customer-facing re-auth
message.

## B3 explicit AI-credit grant

- A grant may carry `aiCredits` (whole number 1–10,000,000; a technical safety ceiling, not a
  price or allowance policy). Preview reports per-workspace before/after credits and the UTC month.
- `platformGrantService` materialises active covering grant credits into the existing
  `aiCreditsGranted` / `aiCreditsGrantedMonth` fields (`aiCreditsGrantSource: 'platform_grant'`
  marks a grant-owned mirror). `planCapacity.assistantUsage()` resolves the same covering grants,
  so an expired or revoked grant stops counting immediately even before the daily sweep.
- Credits follow the existing one-month no-rollover rule (`grantedAt`'s UTC month). Overlapping
  active grants sum. A workspace manual value is preserved when no covering grant carries credits.
- Migration `supabase/migrations/20261221000003_admin_grants_credits.sql` adds a database check
  constraint on `data.aiCredits`. `aiCreditsGrantSource` is in the restore-protected field list.

**Owner policy decisions still open:** whether grants may carry AI credits at all, maximum
amount/cost policy, and whether recurring monthly or one-month credits are sold.

## B6/C7 legacy give-access retirement and D4 comparison

- `POST /api/v1/admin/give-access` is a compatibility refusal only
  (`src/server/services/legacyGiveAccessCompat.ts`); `GiveAccessPanel` renders the canonical
  `GrantManagementPanel` and never calls the retired route.
  `src/tests/b6-give-access-retired.test.ts` scans `src/` to prove no UI or non-compat route names
  the endpoint. `src/tests/acc1-give-access.test.ts` keeps the in-process `giveAccess()` adapter
  tests as historical compatibility coverage; no route or UI uses that adapter.
- `scripts/grant-migration-report.mjs` now emits a per-workspace `current` vs `proposed` policy
  comparison (plan, bypass, source and differences) plus summary counts. It remains offline,
  read-only and performs zero writes. Representative-fixture tests are in
  `scripts/grant-migration-report.test.mjs`; the dry-run/rollback design is in
  `docs/GRANT_MIGRATION_DRY_RUN.md`.

## Browser journeys (D3)

- `e2e/d3-admin-grant-journey.spec.ts`: preview with AI credits, stale-session refusal, canonical
  grant create, canonical plan override, platform-admin role grant/remove, and proof that the
  retired give-access endpoint is never called.
- `e2e/d3-customer-billing-journey.spec.ts`: Team screen shows the effective grant plan source,
  grant expiry, unlimited seats and Stripe-separate notice; only GET calls occur (no checkout or
  verify-session).

Both specs mock all APIs in-page and do not touch live billing or production data.

## Remaining gaps / owner decisions

- Production grant-migration run and legacy give-access retirement timing remain owner decisions
  (existing open items); the route is already refused in code.
- Real admin MFA enrollment data for production admins is not changed here.
- Compliance-grade MFA/webauthn enrollment cannot be verified in fixtures; CI uses signed test
  JWTs with `aal`/`amr` claims matching Supabase's shape. Independent review (E16) remains needed.
