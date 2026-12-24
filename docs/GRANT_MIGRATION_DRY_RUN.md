# Grant migration dry-run and rollback design (#1335 C6/D4)

Status: offline report and design prepared; **no production migration or backfill has run**.
The authoritative model stays `src/lib/entitlements.ts` and `src/server/services/platformGrantService.ts`.
This document describes how an owner-approved migration would read legacy data and what would
need an explicit decision. It does not infer access, charges or plan tiers.

## Read-only discrepancy report

`scripts/grant-migration-report.mjs` reads one exported JSON snapshot and prints findings. It
opens no database connection, performs zero writes and never creates a grant.

The proposed outcome comes from the product's own `resolveEffectiveEntitlement`, not from a copy of its rules.

To make the snapshot, run `scripts/grant-migration-export.sql` in the SQL editor and save the one value it returns as
`snapshot.json`. It is a single `select`: it changes nothing, and it leaves out names, emails, amounts and Stripe ids.

Snapshot shape:

```json
{
  "workspaces": [{ "id": "ws_1", "uid": "user_1", "plan": "sandbox", "bypassBilling": true }],
  "platformGrants": [{ "id": "grant_1", "uid": "user_1", "kind": "tester", "scope": "all_owned_workspaces", "status": "active" }],
  "auditLogs": [{ "id": "a1", "action": "ADMIN_ACCESS_GIVEN", "entityId": "ws_1", "details": { "description": "..." } }]
}
```

Run:

```bash
node scripts/grant-migration-report.mjs snapshot.json
node scripts/grant-migration-report.mjs snapshot.json --json
node --test scripts/grant-migration-report.test.mjs
```

The snapshot may contain `workspaces`, `platformGrants` and `auditLogs`; optional `current` vs
`proposed` comparison uses the same records (no extra policy input is guessed).

Every finding has `category`, `evidence`, `proposedAction` and `requiresOwnerDecision`.
Categories that the owner must decide (the tool never repairs them automatically):

| Category | Why the owner must decide |
|---|---|
| `legacy_bypass_no_grant` / `preserved_legacy_bypass` | Access exists without a durable grant; its intended kind, scope and expiry are unknown. |
| `grant_mirror_missing` | A mirror names a grant record that is gone; whether to restore access or let it end is a policy choice. |
| `unknown_plan_value` | A stored plan is not in `plans.ts` or its aliases; do not guess a paid tier. |
| `plan_without_subscription_or_grant` | Could be an audited override or a legacy give-access preset; the audit trail decides. |
| `tester_with_paid_subscription` | Stripe charges must remain; the customer-facing label for a paying tester is a commercial choice. |
| `tester_audit_only` | Audit text mentions tester access but no durable grant exists; creating one is a new grant, not a replay. |
| `unknown_grant_kind` / `selected_grant_without_workspaces` | Malformed grant rows are quarantined for review. |

Mechanical, evidence-backed cleanups (still only in an owner-approved run):
`plan_alias` (maps through `planFor`), `grant_mirror_ended`, `mirror_expired`,
`active_grant_mirror_off`, `mirror_grant_mismatch`, `stale_grant_baseline`. Each proposes the
same recomputation `platformGrantMirror.ts` already uses; none creates or revokes a grant by itself.

## D4 — current vs proposed policy comparison

The report now also prints a `comparison` table (JSON) and text section per workspace. It compares
the **current stored legacy outcome** (`bypassBilling`, stored plan, derived source) with the
**proposed canonical effective-entitlement outcome** from `src/lib/entitlements.ts` on the same
exported records: active covering grants (including co-owners), legacy bypass preservation, stale
grant baseline release, paid subscription facts and stored plan overrides. Each row lists
`current`, `proposed`, `same` and concrete `differences` (`plan`, `bypass`, `source`), and carries
`requiresOwnerDecision` when that workspace has an owner-review finding (legacy bypass without a
grant, unknown plan, plan without subscription/grant, tester with paid subscription).

Summary counts: `comparisonSame`, `comparisonDiffers`, `comparisonNeedsOwnerReview`. The comparison
is still read-only (`writesPerformed: 0`) and never modifies the snapshot. Tests with representative
synthetic/redacted records live in `scripts/grant-migration-report.test.mjs`; no real customer data
is included or accessed.

## Proposed migration sequence (not run)

1. Export a redacted snapshot and run the report. Save the report with the PR/issue evidence.
2. Owner reviews every finding with `requiresOwnerDecision: true` and records decisions.
3. Rehearse on synthetic accounts in a disposable database (`npm run db:test-setup`).
4. Only after approval: write each agreed grant through `createPlatformGrant` (audited,
   idempotent) and let mirror recomputation follow the existing service; normalize plan aliases
   through the normal audited workspace write. Never write `platformGrants` directly from a script.
5. Re-run the report and the entitlement-contract tests.

## Rollback and recovery

- Before step 4, take a logical export of `workspaces`, `platformGrants` and `auditLogs` (not a
  production mutation). Keep it with the run id.
- Every approved write is one transaction with an audit row (`PLATFORM_GRANT_CREATED` /
  `PLATFORM_GRANT_REVOKED`, `ADMIN_WORKSPACE_UPDATED`). A rollback is a new, audited reversal:
  revoke grants created by the run with a reason naming the run id, and restore prior plan
  mirrors from the snapshot's recorded values. Do not delete audit rows.
- If any step fails midway, stop. The report rerun shows what changed; reconcile before adding
  more writes. Current customer access and Stripe billing are preserved throughout.

## What is deliberately not done

No production data read, no production migration, no live-account edit, no Stripe change and no
grant creation happened during this work. The script and tests run only on local files. Running the
comparison on a real exported customer snapshot still needs the owner's approval and a redacted
copy; that is a separate data-handling decision.
