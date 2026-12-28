# AI #4 SEC-2i — bank reconciliation commit authority

**Status: author-complete; needs independent review and new-head CI before merge.**
This is a focused SEC-1/SEC-2 slice, not broad SEC-1/SEC-2 certification.

## Defect and boundary

Reconciliation preflight reads the workspace and the target document before the serialized
command transaction begins. A concurrent serialization retry can therefore observe a newer
committed state than preflight. Three session writes did not recheck that authoritative state
before buffering a write:

- `updateBankLineInTransaction` read the bank line but did not recheck its workspace or the
  line's posting period inside the transaction.
- `clearEntriesInTransaction` validated the transaction with the workspace snapshot captured
  in `prepareClearEntries`, not the workspace read inside the commit transaction.
- `completeReconciliationInTransaction` checked the statement period only in preflight and did
  not recheck it in the commit transaction.

The fixes reread the authoritative workspace row (and, for a bank line, the authoritative line
row) in the same transaction and refuse the write before buffering it:

- a bank line that moved to another workspace after preflight is refused as not found in this
  workspace;
- a bank line whose posting period was closed after preflight is refused as period locked;
- clear and complete refuse a period that was closed after preflight;
- clear uses the transaction's workspace snapshot for `TransactionValidator` ownership and
  period checks.

No posting formula, allocation, FX, document schema, migration, RLS policy or audit-chain rule
changes. The existing `cashMovementRefusal` and ledger-door checks are unchanged.

## Independent audit required

Files and functions:

- `src/areas/banking/server/reconciliationSessionWriteService.ts`
  - `updateBankLineInTransaction`
  - `clearEntriesInTransaction`
  - `completeReconciliationInTransaction`
- `src/areas/banking/commands/reconciliations.ts`
  - `reconciliations.bankline` handler

Financial rules that must still hold:

- bank lines, cleared marks and completed statements change only through the existing reconciliation
  command or legacy route;
- entries remain balanced in whole minor units; bank-line currency is not converted by a
  reconciliation mark;
- completed statements still require the beginning balance plus selected cash legs to equal the
  statement balance;
- closed periods block line edits, clear marks and completed statements.

Security boundaries:

- owners, accountants and bookkeepers only for the reconciliation commands;
- a line/envelope from another workspace is refused; unsigned callers receive 401 and read-only
  API keys receive 403;
- the same person and API-key write controls prove a local row is not over-restricted.

Database contracts:

- no table, column, trigger, RLS or migration change;
- all writes remain inside the existing serialized transaction, audit chain and outbox path;
- refusals must leave both workspaces' persisted rows, audit rows and outbox rows unchanged.

## Controls

`src/tests/security-sec2i-bankline-commit-postgres.test.ts` uses real HTTP, ES256 JWTs,
`createApp()` and PostgreSQL. A fixture holds the target row with `FOR UPDATE`, waits for the
real HTTP transaction to reach that lock, mutates the authoritative row, then releases it. This
forces the production serialization path rather than asserting an arbitrary timing race.

- command and legacy bank-line doors, person and API-key principals: moved line refused with 404
  and both books unchanged; local retry succeeds.
- command and legacy doors: period closed after preflight refused with 409; local retry succeeds.
- clear and complete: period closed after preflight refused (clear 400 `PERIOD_LOCKED`, complete
  409); local clear marks `isCleared`; local complete stores the statement, marks the entry
  reconciled and keeps the worked 3,000-cent amount.
- viewer, foreign envelope, unsigned caller and read-only key are refused with 403/401 and no
  persisted change; bookkeeper succeeds.

Raw-SQL snapshots include workspaces, bankLines, transactions, chartAccounts, auditLogs,
outboxEvents, notifications, numberingSeries, idempotencyKeys, payments, paymentAllocations,
reconciliations and quotaMeters.

## Results

Pinned at current main before the fix: **2 pass, 7 fail**. After the fix: **9 pass**.

- `security-sec2i-bankline-commit-postgres.test.ts`: 9 pass.
- With `reconcile-commands.test.ts` and `reconcile-endpoint.test.ts` under `LF_TEST_CURRENCY=JPY`:
  27 pass.
- Same neighbors under `LF_TEST_CURRENCY=KWD`: 27 pass.
- Existing `security-sec2e-postgres.test.ts`: 13 pass.
- `tsc --noEmit` and ESLint on the changed files: pass.

The positive controls prove local authority still works; the negative controls prove a stale
preflight cannot become a committed reconciliation effect. No certification claim is made until
independent review and full CI complete.
