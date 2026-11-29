# Batch 01: database migrations

Status: **done**. Findings: PR-005, PR-006, PR-010. Method: see `COVERAGE.md`.

## End state checked (fresh database, all 75 migrations)

- **RLS**
  - On for every table in `public` (70), `sandbox` (71) and `assistant`.
  - The 69 `sandbox_read.*` relations are `security_invoker` views, so the RLS of the tables underneath applies.
- **Policies**
  - 195 in `public`, 71 in `sandbox`.
  - Permissive policies for `authenticated` are SELECT only.
  - Restrictive: `two_step_login` (67, ALL commands) and `sandbox_no_live_read` (26).
- **Grants and schemas**
  - `anon`: no table grants.
  - Schemas: `anon` may use only `public`. `authenticated` may use `public` and `private`.
- **Security-definer functions:** all have a fixed `search_path`.
  - `private.lf_ws_role`, `lf_assert_table` and `lf_mfa_ok` are callable by `authenticated` on purpose; RLS helpers need them.
  - The `public` trigger functions refuse direct calls.
- **Browser-facing RPCs:** `lf_update`, `lf_set`, `lf_delete` and `lf_batch` are `security invoker`, so RLS applies. With no write policies, they always refuse.
- **`lf_sandbox` role**
  - `nologin noinherit nobypassrls`.
  - Live reads are limited to the 43 tables in `sandbox.has_live_book_read`, filtered to the active workspace. Every other table has a restrictive deny policy.
  - The scope comes from the `lf.sandbox_id` GUC, set by `src/server/db/pg/sandbox.ts:23` after authorization.

## Ledger triggers read

- **`lf_enforce_balanced_ledger`** (on `transactions` and `journalEntries`, live and sandbox)
  - Whole-cent lines that sum to 0.
  - Home-currency amounts are settled by rounding each line, then assigning any residual of `≤ line_count` cents at a single foreign rate to the largest line.
  - Skips: draft, void, failed, deleted, ghost, forecast and `simulation` workspaces.
- **`lf_transactions_ledger_integrity`**
  - Account IDs must exist in the workspace chart. This is skipped when the workspace has no chart accounts at all, which is acceptable for a new workspace.
  - Skips year-end-close entries. The balance trigger above still checks them.
- **`lf.allow_corrupt_fixture` escape hatch:** for non-client callers only. It is set only by test helpers (`balanceRouteHarness.ts:17`, `rls.test.sql`).
- **`lf_period_balances_stale`**
  - Runs on `transactions` only, and marks snapshots with `asOf >= date` as stale.
  - Chart account `type` cannot change after creation (`chartaccount.update` takes no `type`), so the classification behind `retainedEarnings` in a snapshot cannot go stale.
- **`lf_document_settlement_guard` and `lf_guard_document_settlement`:** client-only checks, unreachable now that browser writes are closed.
- **`lf_stock_move_db_seq` and `lf_repost_mark`:** the restore marker is a temp table, so it is visible only to its own session. `setval` only moves forward.

## Leads closed

- **M1 "no RLS":** false positive caused by schema-qualified names.
- **M2 `using (true)`:** the `lf_rules` catalog, `lf_sandbox` only.
- **M3 (overlay L148, boundary L36):** false positives. `set search_path` is on the next line.

## Notes for later batches

- `invoices`, `inventory`, `transactions` and `bills` allowlists: see PR-005 and PR-006.
- Employee bank fields are stored in plain text in `employees.data` (`bankRouting`, `bankAccount`). See PR-004 for where they can leave the server.
