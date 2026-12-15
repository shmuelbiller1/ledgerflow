# TY1 — data-check and US-quarter year rollover

## Current follow-up status — 4 Dec 2026

The original implementation below is the history of commit `982c83a6`, **not** a
claim that 2027 remains unrecorded. The user requested both published tax data
and general missing-year protection. The sourced follow-up at the end adds the
2027 rows; missing-reference protection now has explicit 2028/2030/2099 evidence.
Independent tax review and new-head CI remain pending; PR #1357 is not merged.

## Original scope and reproduced contract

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


## Sourced 2027 follow-up — 4 Dec 2026

### Official evidence and dated reference

- IRS Rev. Proc. 2026-35, **§3.52**, explicitly sets the calendar-2027
  §6041(a) amount to **$2,100**:
  <https://www.irs.gov/pub/irs-drop/rp-26-35.pdf> (read §3.52, not the PDF's
  placeholder release line).
- Official IRS newsroom **IR-2026-133, 5 Nov 2026**, announces that revenue
  procedure and links the PDF:
  <https://www.irs.gov/newsroom/irs-releases-tax-inflation-adjustments-for-tax-year-2027-taxpayers-continue-to-benefit-from-the-working-families-tax-cuts>.
- **26 USC 6041A(a)(2)** applies the calendar-year amount under §6041(a) to
  nonemployee compensation; the official US Code search text confirms that
  cross-reference and the Public Law 119-21 §70433(c) amendment:
  <https://uscode.house.gov/view.xhtml?req=%28title%3A26+section%3A6041A+edition%3Aprelim%29>.
  Direct Code page retrieval failed; official search text and IRS IRB 2026-19
  corroborated the cross-reference. Do not treat this as live filing acceptance.

The authoritative `us1099Thresholds` table now contains two dated rows,
2027-01-01 through 2027-12-31, **210000 USD cents**, with the Rev. Proc. source
and retrieval date 2026-12-04. Ordinary NEC and MISC use that same owner;
2025 $600, 2026 $2,000, royalties $10 and attorney gross proceeds $600 remain.
No rate is copied into 2028 or later. The strict financial APIs still refuse an
unrecorded ordinary threshold. The unchanged royalty-only preview can still
operate in 2028 because its own box has a reference.

`taxTableLastDays` advances **only** the 1099 family to 2027-12-31 so the actual
readiness screen and assistant agree with the table. The four other families
still warn after 2026; this is not an all-tax-data update. The documented
`LF_REFRESH_TAX_TABLE_PRINTS=1` command changes only the two new row hashes and
the 1099 coverage-date hash. No gate, tolerance, source-row hash or financial
safeguard was removed.

### Reproduction, consumer checks and omissions

The new isolated published-rate regression was RED at `982c83a6` (one failure:
missing 2027 row), then GREEN with the new reference. USD worked figures are
209999 cents below versus 210000 at the floor, for both ordinary kinds.
Updated negative tests use genuinely unrecorded 2028, not the now-known 2027:
- 2027 preview, payroll list, data-quality report and quarter use $2,100;
  readiness is exercised at the production component boundary by changing the
  tax-year input between 2027 and 2028. The quarter carries the same figures.
- Data checks exercise 2019 plus 2028/2030/2099: one missing-reference notice,
  independent missing-account and pricing findings, no check-error fallback.
- Real PostgreSQL nightly persists the genuine 2027 findings without a false
  unavailable notice, then checks 2028/2030/2099 without abandoning the
  workspace; the missing-account finding remains and the paused note is saved.
- Future quarter model and CSV exercise 2028/2030/2099 with no guessed figures;
  report/CSV/health/quarter DOM negatives continue to exercise 2028.
- Assistant/stale-family checks prove known-2027 1099 coverage does not remove
  other families' stale warnings, and 1099 warns again for 2028.

Follow-up author validation: **154 PASS, zero skips, each USD/JPY/KWD**, all with
`TZ=Pacific/Auckland` and the real-PG URL above. Eighteen test files cover the
ten changed tests plus fingerprints, vendor readiness model/view, preview
model/view, golden fixture view, algorithms, and settlement health. Logs:
`/tmp/ai4-ty1-years-{USD,JPY,KWD}.log`. Full TypeScript (Node24, 3GiB heap) and
12-file touched ESLint (zero warnings) pass. The published-row red control is
`/tmp/ai4-ty1-2027-source-before.log`; fingerprint refresh and normal reruns pass.

Atlas regenerated before follow-up edits at `982c83a6`; table/coverage, tests,
fixture, evidence and queue impacts inspected. Open-PR file snapshot found only
our own #1357 overlap. No new route/schema/migration/RLS/authz or currency
conversion is introduced. US statutory figures remain USD minor units, not
JPY/KWD-denominated tax floors. Currency runs retain the existing explicit
non-USD refusal/digit behavior. Existing algorithm custom-threshold behavior
was not redesigned. Component tests are not a new browser E2E run. Prior CI
results belong to `982c83a6`, not this follow-up; independent tax audit and
new-head CI are required before maintainer merge. No self-merge.
