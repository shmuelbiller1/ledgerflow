# Month-end close automation measurement (#1319)

The Month-End Close screen computes a month-scoped **no-touch bank rate** using `computeNoTouchRate`
from `src/lib/practiceAutomation.ts` and displays it only when data is ready: percentage and
numerator/denominator. This is a measured indicator for the selected workspace/month, not a
company-wide or market-wide claim.

## Definition and limits

- Denominator: bank-feed lines whose date is in the selected month.
- Numerator: lines linked to a postable transaction with evidence of a rule/history/automatic
  categorization, and no detected human edit.
- Pending lines, ignored/excluded lines and unmatched or non-postable linked transactions are not
  added to the numerator. The denominator includes the month's bank-feed lines, including pending
  and excluded lines; the report lists pending and excluded counts separately.
- The metric is not a verified measure of all close work automated. It does not establish that
  reconciliation, accruals, review, approval, or period close were automated correctly.
- It is null for an empty sample (never 0% or 100%), and the UI withholds it when workspace data is
  incomplete. Report the month, sample size, numerator, exclusions and data completeness with any
  customer-specific figure.

## Reproducible measurement tool

- Pure calculation and aggregation: `src/lib/closeAutomationMeasurement.ts`
  (`measureCloseAutomationWorkspace`, `aggregateCloseAutomation`) reuse `computeNoTouchRate`; the
  aggregate adds numerators and denominators first, then computes the rate.
- Read-only server service: `src/server/services/closeAutomationService.ts`
  (`measureWorkspaceCloseAutomation`, `measureCloseAutomation`). It returns counts, the rate and
  per-workspace rows only, writes nothing, and does not expose transaction details.
- Read-only script:
  ```bash
  NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
    npx tsx scripts/close-automation-measure.ts --month 2026-11 [--workspaces ws_a,ws_b]
  ```
  The database mode refuses any database that is not a disposable loopback test database.
- Real workspace export mode (no database or credentials):
  ```bash
  npx tsx scripts/close-automation-measure.ts --month 2026-11 --input path/to/export.json [--workspaces ws_a,ws_b]
  ```
  Exact input Shmuel must supply: one owner-authorized workspace export/backup JSON and the month
  (`YYYY-MM`). The JSON must be either one workspace backup
  `{ "schemaVersion": 1, "workspace": { "id": "ws_...", "name": "..." }, "bankLines": [...], "transactions": [...] }`,
  one workspace object `{ "workspaceId": "ws_...", "workspaceName": "...", "bankLines": [...], "transactions": [...] }`,
  or several of those in `{ "workspaces": [ ... ] }` / an array. Each entry needs a workspace id and
  the `bankLines` and `transactions` arrays. `--workspaces` filters a multi-workspace file. The script
  prints counts, exclusions and the rate; it never writes to the file and never guesses a percentage.
  Do not paste raw customer books into a PR, issue or chat: run it locally and share only the printed
  counts and the month/sample size.
  The parser and aggregation live in `src/lib/closeAutomationExport.ts` and use the same
  `measureCloseAutomationWorkspace` + `aggregateCloseAutomation` functions as the database service.
- Fixture evidence: `src/tests/close-automation-measurement.test.ts` proves the arithmetic (e.g. one
  of two lines no-touch = 50%; aggregate 3/5 = 60%, not an average of rates), month scoping,
  separate pending/edited/excluded counts, null on empty data and read-only behaviour.

## Current evidence status

**No representative customer dataset exists in this repository, and no production data was read.**
Therefore no general automation percentage is recorded here. Any earlier 80–90% market claim is
unsupported. Use only observed workspace-specific results from the export mode above (or an
authorized read-only copy), with customer permission and the methodology above. Shmuel must
supply the real workspace export and month before any customer-specific figure can be reported.
