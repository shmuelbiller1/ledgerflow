# Admin support operations (#1335 E4, E6, E7, E9–E13)

_Added 21 Dec 2026 on PR #1467. One entitlement model, one resolver, one audit trail._

These screens and routes finish the remaining #1335 admin operations items. They reuse the
existing effective-entitlement resolver (`src/lib/entitlements.ts`), the existing grant ledger
(`platformGrantService.ts`), the existing admin directory (`adminDirectoryService.ts`), the existing
personal-data and account-deletion services, and the existing mail transport. They never create a
second entitlement, metering or billing system, and they never charge, cancel, refund or change a
plan.

## Routes

All routes are mounted under `/api/v1/admin/operations` by
`src/server/routes/adminOperationsRoutes.ts` (`registerAdminOperationsRoutes(app)`). Every route
requires a verified person session (`authenticate`); API-key sessions are refused. Capability checks
read the directory/staff records, never a JWT claim alone.

| Route | Capability | Writes | Step-up |
|---|---|---|---|
| `GET /me` | signed-in person | no | no |
| `GET /overview` | `operations.view` | no | no |
| `GET /timeline` | `operations.view` | no | no |
| `GET /billing` (`uid` or `email`) | `billing.view` | no | no |
| `GET /cohort` | `operations.view` | no | no |
| `POST /cohort/feedback` | `cohort.feedback` | yes | yes |
| `POST /cohort/reset/preview` | `cohort.reset` | no | no |
| `POST /cohort/reset` | `cohort.reset` | yes | yes |
| `GET/POST /notes` | `operations.view` / `notes.write` | POST | POST |
| `GET/POST /invitations` | `invitations.send` | POST | POST |
| `POST /invitations/:id/revoke` | `invitations.send` | yes | yes |
| `POST /invitations/accept` | signed-in invitee, verified matching email | yes | no (`authenticate` only) |
| `GET /staff`, `PUT /staff/:uid`, `POST /staff/:uid/revoke` | `staff.assign` (platform admin only) | PUT/revoke | yes |
| `GET/POST /data-rights`, `PATCH /data-rights/:id` | `data_rights.manage` | POST/PATCH | yes |
| `POST /data-rights/:id/export` | `data_rights.manage` | yes | yes |
| `POST /data-rights/:id/delete-account` | `data_rights.manage` **and platform admin** | yes | yes |

Sensitive writes also require `requireAdminStepUp` (`src/server/services/adminStepUpService.ts`):
an `aal2` person session signed in within the last 15 minutes with a verifiable `auth_time`.

## E6 — support capability roles (proposed matrix, implemented)

Platform staff capabilities are defined in `src/lib/supportRoles.ts` and stored in
`platformStaffRoles` (one record per person, bounded history). They are separate from workspace roles
and never imply platform-admin privilege. A platform admin (`admins` index or `users.role === 'admin'`)
gets every capability; a support staff member gets the union of their active roles. No support role
has `staff.assign`.

| Role | Capabilities | Purpose |
|---|---|---|
| `support_viewer` | `operations.view` | Read-only overview, timeline, tester cohort and notes |
| `support_agent` | `operations.view`, `notes.write`, `cohort.feedback` | Triage notes and tester feedback |
| `billing_manager` | `billing.view` | Read-only billing facts and grant/override mirror/drift |
| `access_manager` | `operations.view`, `notes.write`, `cohort.reset`, `invitations.send` | Invite support staff (not platform admins), reset isolated tester environments |
| `data_rights_manager` | `operations.view`, `data_rights.manage` | Data-rights requests and confirmed personal-data export |
| `security_operator` | `operations.view`, `notes.write` | Security timeline and notes (account actions stay admin-only) |

No support role reads accounting transactions, customer documents or private books. There is no
impersonation path.

## E4 — admin and staff invitations

`adminInvitationService.ts` creates a durable pending record with a one-time `inv_` token. Only the
SHA-256 hash is stored; the token appears once in the email link. The service creates no account,
password or verification: the invitee signs up and verifies their own email through the normal
auth flow, then `POST /invitations/accept` checks the signed-in verified email matches the
invitation and the token is unexpired/unrevoked. Nothing is granted before acceptance.

- Idempotency: the same `operationId` returns the pending record and sends no second email.
- Duplicate pending invitation for the same email: 409.
- Email delivery is required: if no mail provider is configured the request fails with 503 before
  any record is written (never a false "sent").
- `platform_admin` invitations require a platform admin actor (an `access_manager` gets 403).
- Acceptance of a platform-admin invitation uses `setPlatformAdminRole` (directory `users.role` +
  `admins` index, audited). Support-role acceptance writes the staff record + audit in one
  transaction.
- Revocation is audited; accepted invitations cannot be revoked.

## E7 — tester cohort lifecycle

`testerCohortService.ts` and `GET /cohort` show, for each tester grant (kind `tester`): purpose,
granted/expiry dates, lifecycle (`active`, `ending_soon`, `ended`, `revoked`), owned workspaces with
their environment label (`environment` value or `not marked`), a **live account** flag (paid
subscription or subscription status) versus **isolated test environment**, feedback and reset
eligibility.

- Feedback (`testerFeedback`): outcome (`positive`/`neutral`/`issue`), card-number-masked message up
  to 2000 characters, optional workspace owned by that tester, optional `followUpOptIn` flag, author
  and time, audited as `TESTER_FEEDBACK_RECORDED`. Only a person with a tester grant can receive it.
- Environment reset is bounded and safe: it requires the workspace to have `environment` equal to
  `sandbox` or `demo` **and** `isTestEnvironment === true`, owned by the tester, with no Stripe
  subscription/subscription plan/paid status. A live marked workspace is refused with 409 and its
  books are untouched. A confirmation phrase (`RESET TEST ENVIRONMENT`) and an 8+ character reason
  are required. It removes only rows from the 15 allowlisted demo/document collections (capped at
  2000 rows per collection; above the cap it refuses rather than truncate), never `workspaces`,
  `auditLogs`, billing/subscription fields or grant records. Each run stores counts and is audited
  as `TESTER_ENVIRONMENT_RESET`.
- The reset was never run against production data in this PR; tests use a disposable PostgreSQL
  fixture.

## E9 — admin support timeline

`buildSupportTimeline` (`GET /timeline?userId=…` or `?workspaceId=…`) merges, newest first, bounded
(≤200 entries, `before` cursor): audit log entries (action/description/actor, description clipped
and card-masked), grants, admin notes, staff invitations, tester feedback, tester resets and
data-rights requests. It returns `sourcesUnavailable` when a source query fails instead of hiding
it. It never returns private document bodies, transaction lines, tokens or note bodies.

## E10 — operational overview

`buildOperationalOverview` (`GET /overview`) reports only measured values:

- schedule/job configuration from `jobRegistry` (read-only), last daily run (`jobRuns/daily_latest`)
  with explicit `null` when absent/unreadable;
- counts: suspended accounts, orphaned auth identities, active grants, expiring grants in 7 days,
  expired grants awaiting the expiry sweep, active tester grants, pending/retry/processing outbox
  events, dead-letter outbox events, failed email events, open/in-review data-rights requests.

Each metric is `{ value: number | null, note? }`. A failed query yields `value: null` and adds the
metric to `unavailable` — never a fake zero. No invented thresholds or SLAs.

## E11 — billing operations (read-only)

`buildBillingOps` (`GET /billing?uid=…` or `?email=…`) resolves each owned workspace through
`resolveEffectiveEntitlement` with the same owner-grant set enforcement reads, then reports effective
plan/source, tester label, whether Stripe still bills the workspace (`stillBilled`), masked
subscription id (`sub_••••7890`), Stripe status/plan/payment status, grant mirror fields,
discrepancies and source provenance. Subscription ids are never returned in full. No route in this
module writes billing, Stripe, plan or subscription fields.

## E12 — data rights

`dataRightsService.ts` and `/data-rights` routes:

- Requests (`access`, `export`, `deletion`, `rectification`) require a reason, target an existing
  profile, are unique per subject+type while open/in review, and keep a bounded history. Audited on
  create/update.
- Export runs the existing `collectPersonalData` service after the exact confirmation
  `EXPORT PERSONAL DATA`; it closes the request and audits `DATA_RIGHTS_EXPORT_RUN` (without copying
  the exported contents into the audit row). Only `data_rights.manage` can call it.
- Account deletion runs the existing `deleteAccount` service, requires the exact confirmation
  `DELETE ACCOUNT`, and is restricted to platform admins (`data_rights.manage` alone gets 403).
  Existing deletion guards still apply: another owner/member blocks deletion with 409 and no data is
  erased. Audited as `DATA_RIGHTS_ACCOUNT_DELETED`.
- No deletion or export was run against production data in this PR.

## E13 — admin notes

`adminNotes` store target type (`user` or `workspace`), target id, masked body (≤2000 characters),
a short reason, author uid/email and time. The target must exist. Listing is bounded (≤200) and
scoped by target. The audit row records note id, target and reason — never the note body.

## Data model and security boundary

Migration `supabase/migrations/20261221000002_admin_operations.sql` adds six server-only tables:
`adminInvitations`, `platformStaffRoles`, `adminNotes`, `testerFeedback`,
`testerEnvironmentResets`, `dataRightsRequests`. Each has an `lf_rules` row with no browser-allowed
fields, an `lf_guard` trigger, RLS enabled, browser privileges revoked (read-only grant with no
permissive policy = zero rows; no writes), the `two_step_login` restrictive policy, and a sandbox
overlay with no live read. They are listed as kept platform records after a workspace purge in
`src/constants/collections.ts`. The RLS suite and `security-sweep` cover their closed browser access.

## Remaining owner decisions / limits

1. Whether support roles may be assigned to external contractors, and the expiry/review policy for
   staff assignments (assignments are currently indefinite until revoked).
2. Whether `access_manager` may invite `support_agent`/its own role (currently yes for support roles;
   platform-admin invitations stay admin-only), and whether an email domain allowlist is required.
3. Whether tester environment reset needs a second approver or a background purge job; current flow
   is one confirmed, audited, bounded action.
4. Data-rights retention for request records and notes (kept after workspace purge as compliance
   records today), and whether a support staff member may view exported personal data or only run
   the export.
5. Exact platform-admin step-up policy (window and mandatory MFA) remains a #1335 owner decision;
   the implemented default is 15 minutes with `aal2`.

## Mounting and verification (integrator)

- Routes: in `server.ts`, import `{ registerAdminOperationsRoutes } from "./src/server/routes/adminOperationsRoutes.ts"` and call `registerAdminOperationsRoutes(app)` after `registerAdminRoutes(app, routeContext)` and before the API 404 handler.
- UI: in `src/components/platform/SystemCommandCenterView.tsx`, import `{ AdminOperationsPanel } from './AdminOperationsPanel'` and render `<AdminOperationsPanel />` inside the `activeMainTab === 'users'` branch beside `<GrantManagementPanel />`.
- Migration checksums: run `node scripts/migration-checksums.mjs` and commit `supabase/migration-checksums.json`.
- Authz inventory: regenerate `docs/security/authz-inventory.json` and `docs/security/authz-reviewed-coverage.json` with the existing scripts; the tests import `registerAdminOperationsRoutes` to tie route suites.

## Evidence

- `src/tests/admin-support-roles.test.ts` — capability matrix, least privilege, reset eligibility,
  masking, confirmation gates, overview nulls, timeline validation.
- `src/tests/admin-operations-routes.test.ts` — live HTTP + PostgreSQL: unauthorized/denied
  capabilities, step-up, notes masking/audit, billing masking/read-only, cohort feedback/reset
  (isolated demo removed, live book refused), invitations (token hidden, replay, revoke, role held
  until verified acceptance, admin-only admin invite), staff role assignment, data-rights
  create/update/export/deletion, timeline source merge and overview counts.
- `src/tests/admin-operations-panel.test.tsx` — overview values/nulls, reset confirmation gate,
  notes, billing mask, invitation form.
- Migration checksum and full CI run are recorded on PR #1467.
