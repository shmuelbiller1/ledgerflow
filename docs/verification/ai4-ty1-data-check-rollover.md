# TY1 — data-check and US-quarter year rollover

## Scope and reproduced contract

AI #4 queue item0, GitHub #1324 TY1, due before 1 Jan 2027. Baseline main
`6b309b6611fcce0b98cd73fe77cddb59b3a1ee6f`; Atlas was generated at local merge
`c0a712cd694a176aaf4d669c326da42b55275dfc` with the same source trees before edits.
After #1355 was squash-merged, the fixed Arena branch was reset softly to main
(preserving this task's changes) so the new PR contains no old security commits.

The ordinary 1099 reference table deliberately has no 2027 row. This work does
not research/claim IRS publication status, add a row, reuse2026, return zero,
change a tax threshold or change tax amounts. The notice says **not recorded**,
not that no official publication exists. A missing reference is unavailable
coverage, never a conclusion that no filing is required.

Actual producer/consumer paths checked:
- workspace day → `DATA_CHECKS.filing-party-details` →
  `contactsMissingFilingDetails` → `us1099Thresholds`: 2026-12-31 works,
  2027-01-01 threw and aborted `runDataChecks`.
- `evaluateDataQuality` → `DataQualityReportPanel` / CSV had the same throw.
- dashboard cards and Data Health use `runDataChecks`.
- server `runLedgerHealthMonitor` → `checkLedgerHealth` → shared checks →
  workspace `ledgerHealth` / owner-accountant notices: the 2027 workspace was
  left unchecked (checked0/notified0/left1).
- US-quarter → `vendor1099Readiness` → same reference: separately reproduced
  the2027 throw, even with no payments. Its callers did not use `runDataChecks`.
  Standalone vendor-readiness UI already guards stale tables; do not weaken the
  strict financial preview APIs, which still throw for unsupported thresholds.

## Repair and invariants

- `contactsMissingFilingDetails` reads the optional authoritative NEC row and
  skips only the threshold comparison when absent. Explicit marked-1099,
  withholding, VAT, customer-detail, label and item checks retain their logic.
- `filingDetailsSkippedChecks` supplies one shared report/health notice, including
  missing-currency disclosure without the former stale hard-coded $600 text.
  The existing report's `skippedChecks` status and CSV carry the notice. Data
  Health places it before contact rows so its50-row display cap cannot hide it.
- Each `runDataChecks` entry is isolated. Unexpected exceptions produce a stable
  medium-severity unavailable finding under that check ID; later checks run and
  severity ordering remains. Raw exceptions (which may contain tax IDs) are not
  rendered/exported. Exceptions are not silently converted to all-clear.
- US-quarter checks actual row availability, makes only the 1099 step attention,
  emits no threshold/over-threshold figures and leaves other steps running.
  Its existing CSV detail cell now carries step detail as well as instructions,
  preserving headers/column count and money formatting.
- No route, role, workspace scope, schema, migration, RLS, posting, payment,
  tax-calculation or reference-table change. Existing persisted summary shape
  and notification policy remain. A low finding records the paused reference;
  serious ledger problems still notify owner/accountant, not bookkeeper.

## Red/green evidence

Pinned-baseline source controls:
1. Three initial failures:2027 shared check, injected per-check exception, and
   data-quality report;2026 $1,999.99/$2,000.00 boundary positive passes.
2. Real-PG nightly regression on the old owners:7pass/1fail, actual
   checked0/notified0/left1 versus expected1/1/0. Current owners pass.
3. US-quarter model and rendered-panel tests both fail on original owner with
   the same missing2027 threshold error, then pass with the guard and notice.

Final author checks:
- **121 PASS each USD/JPY/KWD, `TZ=Pacific/Auckland`, zero skips**: data checks,
  data quality DOM/CSV, nightly real-PG, strict1099/mileage/preview regressions,
  settlement health, missing-currency refusals, quarter model/panel/export,
  vendor-readiness, books safety, attention and truncation.
- **100 PASS, zero skips**: other direct Atlas consumers (audit remediation,
  label roles, credits/writeoffs/void, stock closing/history, required/main-path
  labels, tax recompute) plus19authz inventory/ratchet tests.
- Full TypeScript PASS (Node24,3GiB heap); touched8-file ESLint zero warnings;
  real-DB RLS PASS; diff check PASS. First typecheck hit the sandbox's default
  heap ceiling; rerun with more local heap succeeded, no source/gate change.
- Existing JPY/KWD worked-figure checks and quarter CSV-digit regressions retain
  their expectations. New known-year USD boundary is199999 below versus200000
  at the recorded2026 floor; no2027 comparison or FX conversion is invented.

Commands: Node24 `node_modules/tsx/dist/cli.mjs --test` with `NODE_ENV=test`,
`SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic`,
`LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_test`;
currency runs set `LF_TEST_CURRENCY` and `TZ` above. Source/PG/quarter red logs
are `/tmp/ai4-ty1-{before,pg-before,quarter-before}.log`; final currency logs
`/tmp/ai4-ty1-final-{USD,JPY,KWD}.log`, other consumers `impact-neighbors.log`.

## Review / limitations

No open-PR overlap on the eight touched source/test files at author check.
Atlas impacts traced through actual callers, including the independently failing
quarter path; new evidence filenames are not indexed in the baseline Atlas.
Author checks are not independent certification. Review all three owners,
per-check error semantics, persisted health counts and unchanged strict tax
preview behavior. Full CI, bot follow-up and lead review remain required.
No new browser geometry/end-to-end journey, hosted delivery or official2027 tax
source acceptance is claimed; component render tests exercise visible messages.
