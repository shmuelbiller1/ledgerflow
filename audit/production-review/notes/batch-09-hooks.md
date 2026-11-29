# Batch 09: hooks (81 files, 8,714 lines) (done)

**Method so far.**
- Ran a pattern pass over all 81 files: `Math.abs`, `/ 100`, `isPostable`, direct DB writes, status tests, money reductions.
- Read the flagged hooks where they compute or write.
- Direct-write hits were all `Map.delete` false positives. Hooks write through server commands (`runCommand` / `sendRequest`).

## Read and found correct
- **`useLedgerComputation`:** running balances use `isPostable` entries only; the amount sort uses base totals (`baseAbsoluteTotal`); stats audit posted entries only.
- **`useEntityOperations`:** every create, update and delete goes through `/api/v1/...` routes or named commands.
- **`useLedgerData`:**
  - The `workspaces` query has no filter and relies on RLS (tested at setup). Every other query filters by `workspaceId`.
  - Subscriptions are torn down on a workspace or user switch, and `stillHere()` drops late results.
- **`useAutoRules.applyToExisting`** (the live "apply rules to existing entries" path):
  - It dry-runs first, then sends account changes through `/api/v1/transactions/recategorize`, keeping the same bank account, with at most 500 per run. The server-side gaps of `journal.recategorize` are PR-039.
  - Other field changes go through `/api/v1/transactions/batch` (`ledgerBatchUpdate`). That refuses source-document entries and cleared, reconciled, certified or void entries, applies the posting lock, and keeps totals.
- **`transactionActions/importActions`:** parsed statement lines carry no lines, so they become pending bank lines (EG-9) and nothing posts. Only AI receipt lines take the pre-categorised path, and those post as `draft`.

## Minor candidates (not registered)
- **`transactionActions/ruleActions.ts` `handleApplyRules`:** dead code (exported through `useTransactionActions`, no component calls it). If it were wired up, it would rewrite `lines[0]` of every matching entry in the store. For bank-line entries (`bankLineService.ts:185-187` puts the bank line first) that moves the bank side to the rule's account.
- **`transactionActions/postingHelpers.ts:126-200` `balanceTransactionLines`:**
  - One-sided lines are settled against the first cash-role account, falling back to the first asset or the first account in the chart.
  - A 1-minor-unit imbalance is posted to that account as "Rounding Adjustment".
  - The error text uses "$" and `/100` (line 186).
- **`useLedgerComputation` scenario ghosts:** hard-code `currency: 'USD'`, and use the first `asset` account (which may be receivables) as the cash offset. This affects scenarios only.
- **`useAuditTelemetry`:** every liability counts as current, and debit-balance liabilities are added as |balance|. Chart values are `/100`. These are Intelligence visuals.
- **`useAIActions.ts:100-101`:** AI search filters convert minor units with `/100`, so they are wrong for 0- and 3-decimal currencies. Registered in batch 10 as part of **PR-065** (with the register's Min/Max boxes, P-10-5).

## Also read and found correct (second pass)
- **`transactionActions/workspaceActions`:** reset (delete with grace period) and year close (`period.yearclose`) are server commands; the year close sends an idempotency key. Only the success toast uses `/100` with no currency (minor).
- **The 23 `useServer*` read hooks:** they share `useServerAccountReport` / `useServerRangeReport` or the same pattern. Each request is keyed by workspace and range, and a response is applied only if `live && scope.isCurrent()` and the key still matches, so a late answer from another workspace is dropped. The workspace id is sent to the server, which authorizes it.
- **`useCollection`:** always adds `where('workspaceId', '==', target)`; dimension and date windows are extra filters.
- **`useCollaborators`:** presence is read by `currentWorkspaceId`. The `presence_read` policy allows a row only if it is the reader's own or `lf_is_member(data->>'currentWorkspaceId')`, plus the restrictive `two_step_login` and `sandbox_no_live_read` policies. There is no client write policy.
- **`useCommand`:** runs registered command paths through `runCommand` (bearer token, error mapping).
- **The remaining UI hooks** (`useDragReorder`, `useButtonOrder`, `useKeyboardShortcuts`, `useDialog`, `useTimeout`, `usePWAInstall`, `useFormDraft`, `useChartKind`, `useTransactionColumnLayout`, `useStatementColumns`, `usePagedRows`, `useRecordFocus`, `useLexicon` and similar): local UI state or `localStorage` preferences only, with no money or tenant logic.

**Result:** no new finding in batch 09.
