# H-1 unused table grants audit

Branch: `ai21/h1-permission-audit`  
Base: `origin/main` at `1811a11156190a9670332aab6fa4d40b70264ac5`  
This is the audit step only. No migration, grant, code, test or database change is made here.

## Method and result

I checked `information_schema.role_table_grants`, `pg_class.relrowsecurity`,
`pg_policies` and `public.lf_rules` on a scratch PostgreSQL database with every
migration applied. I also used a rolled-back transaction as `authenticated`
with a workspace owner JWT, with user triggers disabled inside the transaction,
to prove that the row rules alone block the candidate writes.

Roles checked: `authenticated`, `anon`, `service_role` and `lf_sandbox`.

- `anon` has no table grants in `public`, `private`, `sandbox`, `sandbox_read` or `assistant`.
- `authenticated` has no table grants outside `public`.
- No table with a browser grant has row security disabled.
- **14 tables** give `authenticated` `INSERT`, `UPDATE` and `DELETE` that no
  working code path uses. Row security alone already blocks every one of those
  writes. They are the remove list.
- **No write grant is kept for `authenticated`.** Every other `authenticated`
  grant is `SELECT`, and stays (see "Kept grants").
- **No missing row-rule finding** was found for `docs/FOR_YOU.md`.

All 14 write tables get their four grants from the initial loop:
`supabase/migrations/20260924190000_init.sql:705-708` (`grant select, insert,
update, delete ... to authenticated` for every `lf_rules` table). The tables
existed in the initial `lf_rules` seed (`20260924190000_init.sql:346-369`).
`20261111000000_ledger_integrity_and_rls_hardening.sql` later set
`allowed_keys = '{}'` for 13 of them (line references per row); `periods` keeps
its field allowlist. The grant loop was never followed by a write revoke for
these tables.

The server writes these tables through `src/server/db/pgFirestore.ts` on the
`DATABASE_URL` connection, not as `authenticated`. The browser data layer
(`src/lib/db/firestore.ts`) reads with direct `SELECT`, and its writes call
`lf_set` / `lf_update` / `lf_delete` / `lf_batch`. Those functions are
`SECURITY INVOKER`, and no permissive `INSERT`, `UPDATE` or `DELETE` policy
exists on the tables below, so those RPC writes already fail the same way as
direct table DML.

## Remove list

For every row: RLS is on, no permissive `INSERT`, `UPDATE` or `DELETE` policy
exists for `authenticated`, and only the restrictive `two_step_login` policy
(plus the listed `SELECT` policy) is present. Scratch result for each table:
`INSERT` failed `42501 new row violates row-level security policy`; `UPDATE`
and `DELETE` changed 0 rows. No code path needs the write grant. Removing it
does not change a successful path.

| Table | Grants to remove | Where the grant is set | What uses it today / what would break | Row rule check | Decision |
|---|---|---|---|---|---|
| `admins` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708`; `20261111000000...:269` sets `allowed_keys = '{}'` | Nothing. Browser reads use `admin_read`; admin routes read/write through the server pool (`src/server/routes/adminRoutes.ts`). No break: writes already fail. | Per-table policies: `admin_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `apiKeys` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708`; `20261111000000...:271` sets `allowed_keys = '{}'` | Nothing. Browser reads own keys through `own_read` (`src/components/platform/useApiHubModel.ts`); server key routes write through the pool (`src/server/routes/apiKeysRoutes.ts`). No break. | `own_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `bankLines` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708`; `20261111000000...:272` sets `allowed_keys = '{}'` | Nothing. Screens read through `member_read`; bank sync and routes write through the server pool. No break. | `member_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `banks` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:273` sets `allowed_keys = '{}'` | Nothing. Server-only bank connections (`src/server/routes/plaidWebhookRoutes.ts`) use the pool. Browser gets zero rows; no break. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `deepAuditJobs` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708`; `20261111000000...:276` sets `allowed_keys = '{}'` | Nothing. Server route/job code uses the pool (`src/server/routes/metricsAuditRoutes.ts`); `member_read` keeps browser reads. No break. | `member_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `emailEvents` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:277` sets `allowed_keys = '{}'` | Nothing. Server email/plan-limit code uses the pool (`src/server/services/planLimitEnforcement.ts`). Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `external_api_cache` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:278` sets `allowed_keys = '{}'` | Nothing. Server cache code uses the pool. Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `idempotencyKeys` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:279` sets `allowed_keys = '{}'` | Nothing. Server idempotency uses the pool. Browser gets zero rows; `supabase/tests/rls.test.sql:522-536` asserts that. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `invites` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708`; `20261111000000...:280` sets `allowed_keys = '{}'` | Nothing. Browser reads use `owner_read` (`20261118120000_invites_owner_read.sql:8-10`); server invite/seat code writes through the pool (`src/server/services/workspaceSeatPolicy.ts`). No break. | `owner_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `jobRuns` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:281` sets `allowed_keys = '{}'` | Nothing. Server purge/background code uses the pool (`src/server/services/workspacePurgeService.ts`). Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `members` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:284` sets `allowed_keys = '{}'` | Nothing. Server membership/admin code uses the pool. Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `numberingSeries` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:285` sets `allowed_keys = '{}'` | Nothing. Server numbering commands use the pool. Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |
| `periods` | `INSERT`, `UPDATE`, `DELETE` | `20260924190000_init.sql:705-708` (allowlist retained from `20260924190000_init.sql:346`) | Nothing. Browser reads periods through `member_read`; period close/reopen commands write through the server pool. No break. | `member_read` (`SELECT`) + restrictive `two_step_login`; no write policy. Scratch: insert `42501`, update/delete 0 rows. | **Remove** |
| `stripeProcessedEvents` | `INSERT`, `UPDATE`, `DELETE` (keep `SELECT`) | `20260924190000_init.sql:705-708`; `20261111000000...:296` sets `allowed_keys = '{}'` | Nothing. Stripe event handling uses the pool (`src/server/services/subscriptionLifecycleService.ts`). Browser gets zero rows. | No permissive policy; restrictive `two_step_login` and `sandbox_no_live_read`. Scratch: select 0 rows, insert `42501`, update/delete 0 rows. | **Remove** |

### Why the `SELECT` grants on the remove-list tables stay

- On `admins`, `apiKeys`, `bankLines`, `deepAuditJobs`, `invites` and `periods`,
  browser reads use the table through PostgREST and a permissive `SELECT`
  policy. Removing `SELECT` would break real screens.
- On `banks`, `emailEvents`, `external_api_cache`, `idempotencyKeys`, `jobRuns`,
  `members`, `numberingSeries` and `stripeProcessedEvents`, there is no browser
  read policy. Their `SELECT` grant is a deliberate parity contract: a browser
  probe gets **zero rows**, not a permission error. `supabase/tests/rls.test.sql:522-536`
  checks that exact result for these tables. Removing `SELECT` would break that
  test and change the probe behaviour, so it stays until AI #1 decides otherwise.

## Kept grants

- **`SELECT`-only server-only tables, kept for the zero-row probe contract:**
  `adminInvitations`, `adminNotes`, `dataRightsRequests`, `testerFeedback`,
  `testerEnvironmentResets`, `platformStaffRoles` (`20261221000002_admin_operations.sql:80-84`);
  `floAccessLog`, `floEmergencyAccess`, `floExecutions`, `floFeedback`,
  `floOpportunities`, `floPreferences`, `floProposalOutcomes`,
  `floRegressionCases` (`20261220120000_flo_quality.sql:38-41`);
  `platformGrants` (`20261211010000_platform_grants.sql:34` and
  `20261211130000_platform_grants_store.sql:41`);
  `sellerBillingRuns` (`20261221000001_seller_billing_metering.sql:36`); and
  `publicFreeInvoices` (`20261221000005_public_free_invoices_select_grant.sql:8`).
  They have RLS on with no permissive `SELECT` policy, so scratch reads returned
  0 rows. The same server-only test loop in `supabase/tests/rls.test.sql:522-536`
  covers them and the migration comments say the zero-row result is intentional.
  No grant is removed here.
- **All other `authenticated` `SELECT` grants:** kept. Browser screens read
  through `src/lib/db/firestore.ts` (`fetchRows` / `getDoc`), and a permissive
  `SELECT` policy admits the rows. I cannot prove these unused.
- **`vendorDirectory`:** it is a view, not a table, and its `WHERE` clause
  enforces workspace membership and two-step login. `src/lib/db/viewOnlyReads.ts`
  sends view-only vendor reads to it. Keep its `SELECT` grant. Its
  `security_barrier` predicate is the row rule; no missing rule finding.
- **`service_role`:** `estimateSignLinks`, `publicFreeInvoices` and
  `publicLinkCodes` have `SELECT`, `INSERT`, `UPDATE`, `DELETE`. This role
  bypasses row rules by design, and `supabase/tests/rls.test.sql` explicitly
  requires these privileges. Keep.
- **`lf_sandbox`:** 46 public read tables plus the `sandbox` / `sandbox_read`
  objects it needs for the assistant overlay. The public reads use the
  `sandbox_read_workspace` policy and the private live-read boundary is a
  restrictive policy; `supabase/tests/rls.test.sql` exercises the role. Keep.

## Step 2 proposal (waiting for AI #1)

After AI #1 says go: one new migration revokes only
`INSERT, UPDATE, DELETE` on the 14 tables above from `authenticated`. Do not
change `SELECT`, view, `service_role` or `lf_sandbox` grants.

Expected verification in Step 2: the browser write attempts still fail (now
from the privilege check as well as RLS); browser reads are unchanged; the
existing server-only and command-cutoff checks in `supabase/tests/rls.test.sql`
stay green; `src/tests/security-sweep.test.ts` stays green; no baseline should
be raised. No application-code change is expected. If a real code path fails,
stop and bring the grant back to AI #1 before changing any test.
