# H02 — restoration and isolation evidence

- **Issue:** #1470, item **H02** — “Verify restoration and isolation with fictional data before enabling real records.”
- **Related work read:** #1684 (backup and restore: signed backups, account archive import into new books, label and closed-month restore rules) and its tests.
- **Branch:** `ai3/h02-restore-isolation`, created from `origin/main` at `6428e3743bf73548237c01ef9cfdc44b9c0634a5` (25 Dec 2026).
- **Tested code head:** `6428e3743bf73548237c01ef9cfdc44b9c0634a5`; this branch adds the story test and this evidence file.
- **Result:** **1 test story passed, 0 failed, 0 skipped.** All three required proofs passed. No product fault was found, so no permission, rule, baseline, limit or timeout was weakened, and no test was skipped.
- **CI:** CI runs on the pull request; no CI run link was available when this file was written (the turn ended after the push without waiting for CI). The command output below is the evidence.

## Environment

- **PostgreSQL:** throwaway local server, `127.0.0.1:55433`, fresh database `h02_test`, created for this run with `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/h02_test`.
- **Database setup:** `npm run db:test-setup` — **pass**, **140 migrations applied** (`H02_SETUP_EXIT:0`).
- **Running the story:** `NODE_ENV=test ENCRYPTION_SECRET=test-ledgerflow-encr-secret-32ch SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/h02_test node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test --test-force-exit --test-timeout=300000 --test-reporter=spec src/tests/h02-restore-isolation-postgres.test.ts`
- **Data:** all names, people, emails, companies and amounts are fictional. No live site, live database or real person was used.

## The test story

File: `src/tests/h02-restore-isolation-postgres.test.ts`

1. **Two separate sets of books, two people.** Person A owns Alder Design Studio (USD); person B owns Birch Field Services (EUR). Each has its own chart, with different balances.
   - Alder before backup: owner investment `100,000`; January sale `120,000`; studio rent `15,000`; plus an unposted draft equipment purchase of `3,000` (work in progress).
   - Birch: owner investment `500,000`; January field work `70,000`; yard rent `9,000`.
2. **Backup in the middle of work.** A takes the workspace backup file (`GET /api/v1/workspaces/:id/export?format=json`) and the signed full-account archive snapshot (`GET /api/v1/account/archive`) while the draft is still unposted. Birch is snapshotted row for row.
3. **Change after the backup.** A posts another sale of `30,000`, changing Alder’s live figures. Birch is unchanged.
4. **Restore into new books.** A creates a new workspace and imports the signed archive snapshot with `account.importarchive` (`from` = Alder’s old workspace).
5. **Three proofs** are asserted.

### Proof 1 — restored books match the moment of the backup

- The new books pass every report check equal to Alder at the backup moment:
  - trial balance: `1010 Cash = 205,000 Dr`, `3000 Capital = 100,000 Cr`, `4000 Sales = 120,000 Cr`, `6100 Rent = 15,000 Dr`; debit total equals credit total; balanced;
  - profit and loss: income `120,000`, expenses `15,000`, net income `105,000`;
  - balance sheet: total assets `205,000`, balanced.
- The restored books hold 4 transactions: the three posted entries plus the draft equipment purchase. The sale posted after the backup is absent.
- The original Alder books keep their post-backup work (cash `235,000`, sales `150,000`, net income `135,000`), so the restore went into new books and did not replace the original.

### Proof 2 — the second set of books was not touched at all

- Every stored row for Birch in every restorable collection, plus `periodBalances`, `stockClosings`, the workspace row and the `transaction_lines` projection, is identical before and after the backup, change, restore and refused isolation attempts. The comparison includes each row’s database `updated_at` value.
- Birch’s figures are identical before and after: `1010 Cash = 561,000 Dr`, `3000 Capital = 500,000 Cr`, `4000 Sales = 70,000 Cr`, `6100 Rent = 9,000 Dr`; income `70,000`, expenses `9,000`, net income `61,000`; total assets `561,000`.

### Proof 3 — a person from one set of books cannot see or change the other set

All cross-person attempts were refused with HTTP `403`:

- Alder’s person cannot read Birch reports, export Birch’s backup, post a journal in Birch, or restore a backup over Birch.
- Birch’s person cannot write to Alder, export Alder’s backup, read Alder’s restored books, import the archive into Alder’s restored books, or restore over Alder’s restored books.
- Alder’s signed account archive contains only Alder’s original and restored workspaces; Birch’s archive contains only Birch’s workspace.
- After all refused attempts, Birch’s stored rows and Alder’s restored figures are still identical to their snapshots.

## Command results

`src/tests/h02-restore-isolation-postgres.test.ts`:
```text
▶ H02 restoration and isolation with fictional books
  ✔ backup mid-work, restore into new books, and prove the second books and the other person stay isolated
✔ H02 restoration and isolation with fictional books
ℹ tests 1
ℹ suites 1
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
H02_TEST_EXIT:0
```

Touched checks:
```text
npx tsc --noEmit                                  -> H02_TYPES_EXIT:0
npx eslint --max-warnings 0 <new test file>       -> H02_ESLINT_EXIT:0
node --test scripts/ci-doc-tests.test.mjs         -> H02_DOC_GUARD_EXIT:0 (6/6 passed)
git diff --check                                  -> H02_DIFF_CHECK_EXIT:0
```

## Faults and follow-up

- **Real faults found in restore or isolation:** none.
- **Faults that would let one workspace see another workspace’s data:** none found.
- **Test-harness note:** the first test run failed inside the test’s own export helper because it read the response body twice while building an assertion message; that helper was fixed before the clean passing run above. It was not a product failure.
- **Not run:** no other tests were needed for this new test-only change; full CI is left to the pull request.
