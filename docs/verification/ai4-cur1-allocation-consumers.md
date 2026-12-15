# AI #4 — CUR-1a/b/c/d allocation-consumer repair

## Contract and baseline

Queue items10–13, from #1349. Baseline **7f38c8feddd2387424bfb60c3f48b05bfa6ff6d6**
(main after merged TY1 #1357). The Arena branch was advanced to that main without
switching branches; prior task commits are already squash-merged. Atlas generated
at this exact revision before edits; seven owners, existing neighbor tests and
queue impacts traced. Open-PR snapshot: no overlap in these owners. This is a
money-reporting batch; no claim that broad SEC-1/SEC-2 is complete.

**One authoritative conversion/allocation:** `lineAmount(whole, tx, books)` →
`labelShares.lineLabelShares(..., books)` / `lineAllocationParts(..., homeWhole)`
→ consumer. Convert once, allocate whole integer home minor units by the existing
sign-symmetric largest-remainder rule. Stored home amounts win. Parts sum to the
whole; reversal cancels each value. No new allocation/FX engine, rounding policy,
posting or period rule. Reports remain read-only and preserve postable/date filters.

Independent worked figures (equal weights on two source minor units):

| Books | Source / rate | Whole in books | Alpha / Beta |
| --- | --- | ---: | ---: |
| USD | EUR .02 × 1.5 | 3 cents | 2 + 1 |
| JPY | USD .02 × 150 | 3 yen | 2 + 1 |
| KWD | EUR .02 × .3337 | 7 fils (.006674 rounded) | 4 + 3 |

A stored home whole of9 splits5+4 regardless of the rate. No source data mutated.

## Producer → consumers and changes

### CUR-1a — project expense
`computeProjectProfitability` already receives books' currency from the report
service/browser. Its expense/cost lines previously omitted it both when sharing
and reading each share; JPY/KWD could be zero or a rounded USD-default part.
Pass it into both existing helpers. Tests compare independent hand numbers with
live `profitByLabel`, sums, drafts/date exclusions and reversal. Invoice revenue,
posted COGS exclusion, estimates and project-budget rules are unchanged.

### CUR-1b — durable snapshots
`buildSnapshot` / closing writers → `snapshotFromEntries` → `sumEntries`, and
`balancesAsOf` post-snapshot deltas now pass the books' currency into the label
split. Workspace currency was already loaded by these paths.

The regression also exposed **label discovery ignoring labels present only in
splitAllocations**. `labelKinds` now discovers those dimensions, so a split-only
project exists in both live and saved buckets, not only the category bucket.

**Old snapshots must not preserve the bug:** new snapshots store the optional
JSON payload marker `labelHomeShares: true`, beside existing `labelShares`.
By-label reads of old/unmarked snapshots recompute from source until rebuilt;
unfiltered account reads may still use them because account sums were unaffected.
All builders use `snapshotFromEntries`. No SQL column/migration/RLS change or
client write authority. Existing payloads remain readable. Possible cost: an old
workspace's first labelled reports read full history until normal snapshot rebuild.

Real PostgreSQL tests: separate workspace per currency, source entries seeded
without modern stored-home filling (balanced legacy fixture), live report before
snapshot → built/saved snapshot with zero entries read → new-entry delta →
old-format snapshot with intentionally wrong label bucket ignored → rebuild.
Every path equals independent figures and the live by-label P&L.

### CUR-1c — offline P&L
`ProfitAndLossView` reads workspaceCurrency before memoized label scoping and
passes it to `scopeTransactionsToLabel`. The optional context is also supported
by the deprecated containing-label helper. Both reuse `lineLabelShares`.
Actual offline screen tests exercise failed server fetch and the project link;
JPY/KWD render the same value as the server calculation. Existing server LABEL_*
refusals are not bypassed; ambiguity/refusal consumer tests continue to pass.
No new cash-basis/compound-filter support or completeness claim.

### CUR-1d — assess before fixing
- Pivot flat/matrix: **affected**, book-currency aggregation. Pass converted whole
  into allocation, books into reads and memo dependencies. Source-lines CSV also
  omitted books and hard-coded two-digit CSV output; now uses the same book
  currency and existing `csvMoneyForBook`. Flat/matrix downloads and source-lines
  downloads are checked in USD/JPY/KWD.
- BudgetManager actuals: **affected**, book-currency budget comparison. Use the
  converted whole for labelled shares and books for split/unlabelled actuals;
  memo depends on book currency. Rendered labelled budget actuals checked. Existing
  period/sign/positive-expense policy is deliberately unchanged, not redesigned.
- `consignmentSettlementCoordinates`: **not affected by this FX bug**. It reads
  source payable `amountCents` as allocation weights, never converts them. Do not
  pass converted book totals into source weights. Protective test proves equal
  source weights stay1+1 across all three books; settlement 9/-9 allocates
  5+4/-5-4 and each coordinate balances. No consignment production change.

## Reproduction and verification

The corrected new fixtures run against exact baseline owner files yield
**17 FAIL / 2 PASS / zero skips**: all project and pure offline scopes, all three
PG paths, both pivot/budget modes and JPY/KWD offline screens fail. USD offline
screen and native-source consignment positive control pass. Baseline owners then
restored to the repaired versions; no assertion, gate or tolerance was weakened.
Logs `/tmp/ai4-cur-pinned-before.log`, original isolated red logs also retained.

Author checks:
- **97 PASS each USD/JPY/KWD, TZ=Pacific/Auckland, zero skips**, including new
  worked figures/DOM/CSV/realPG, existing project/view, snapshots/closing,
  ARCH-6 label shares, label exports, label-budget, expression and identity tests.
  Logs `/tmp/ai4-cur-{USD,JPY,KWD}.log`.
- **34 PASS / zero skips** existing real-PG RCC-1 report-consumer HTTP suite:
  legacy/registry/Flo and wrong-role/workspace/no-sign-in/refused label contracts.
  Log `/tmp/ai4-cur-rcc-contract.log`.
- Full TypeScript Node24/3GiB and touched-file ESLint pass after correcting
  test-only DOM types. No quality-baseline changes. Full CI remains external.

Commands use Node24 `node_modules/tsx/dist/cli.mjs --test`, `NODE_ENV=test`,
`SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic` and
`LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_test`.
No new browser geometry/E2E, live customer-data or broad accounting certification.
Independent audit must check the versioned snapshot fallback, FX/rounding, all
actual screen consumers and unchanged authorization/posting/closed-period rules.

## Independent review correction — rebuild eligibility (4925314292)

Valid P2: the initial new-marker fallback rejected old labelled snapshots, but
both existing rebuild paths still selected only stale/missing ones. Direct
`buildSnapshot` regression did not establish that normal rebuild could upgrade
fresh old payloads. This would preserve correctness through full recompute but
never recover the snapshot's performance through normal rebuild.

`snapshotNeedsRebuild` now covers stale **or missing either split/version marker**
in the shared date plan, including existing dates outside close-year logs.
The relock/job `rebuildSnapshots` now consumes `snapshotRebuildPlan`, the same
eligibility owner the production command uses, rather than duplicating it.

Added real-PG production `POST /transactions/period-balances/rebuild` regression:
fresh unversioned closed-year snapshot → command returns its date → new marker
and exact retained earnings saved → second command returns no work. Remove marker
again → relock/job rebuild upgrades it → second job returns no work. Original
owner12PASS/1FAIL; repaired snapshot+CUR-PG neighbors16PASS, no skips.
Logs `/tmp/ai4-cur-review-{before,after}.log`. Existing wrong-user refusal remains.
Independent final-head confirmation/CI still required; no author certification.

Command/Flo neighbors:34PASS, zero skips, after updating the synthetic "fresh"
snapshot fixture to carry current-format markers and explicitly asserting that
missing either marker schedules upgrade even without closed-year logs, while a
current-format fresh snapshot is not rewritten. The prior expected dates for
current-format fresh/stale/missing snapshots are retained.

## Subsequent bot findings — 4925543304 and 4925543310

Both reproduced on f93889fe, not dismissed as pre-existing:

1. **Base-less FX half ties:** read-time `toHomeMinor` used Math.round, which
   rounded negative ties toward positive infinity; original+reversal left1unit.
   Explicit remedy: reuse existing `convertMinorUnits` (half away from zero)
   for foreign legacy lines without stored home amounts. This changes negative
   half-tie results for **all read-time foreign `lineAmount`/`calculateNetIncome`
   callers**, not only labelled pivots. This is intentional: reports must mirror
   the same whole before allocating. Rate1/native/missing-source legacy branch,
   stored home amounts, and write-time `settleHomeCurrency`/SQL are unchanged.
   No read-time backfill, mutation, new rounding helper or migration.
2. **Unlabelled offline P&L:** separate localCalculation still omitted books
   currency on lineAmount and calculateNetIncome despite labelled scope being
   fixed. Both now receive workspaceCurrency and memo depends on it. Actual UI
   tests check account rows and statement totals, plus a currency-only transition
   keeping raw entries unchanged (JPY3→KWD3000fils, formatted in book units).

Added exact half-minor worked cases across USD/JPY/KWD (2source cents at1.25,
125 and.125 respectively→3book units). They expose the reversal residual in
project/live report, rendered flat/matrix CSV and persisted snapshots+deltas.
PostgreSQL test now appends both reversals after a saved snapshot and its delta,
checking every labelled bucket and account cancel. Existing stored-home cases
and FX rounding/posting/revaluation/reversal neighbors protect unchanged paths.

Pinned expanded tests:24PASS/13FAIL on prior owners; repaired37PASS, then added
currency-only reactive UI regression. Latest42-file money matrix **332PASS each
USD/JPY/KWD Auckland, zero skips**; final currency/auth inventory gates18PASS;
fulltypes3GiB and touchedlint PASS. Logs `/tmp/ai4-bot-money-{before,after}.log`,
`/tmp/ai4-bot-final-USD.log`, `/tmp/ai4-bot-serial-{JPY,KWD}.log`,
`/tmp/ai4-bot-final-gates.log`, `/tmp/ai4-bot-types-serial.log`.
Parallel local JPY+tsc attempt exhausted4GiB sandbox; interrupted output is NOT
counted. Recovered workers and reran serially with test-concurrency2; no test or
financial allowance was weakened. Final-head CI/review still required.

### Final shard follow-up: forensic historical fixture
CI49488800204 caught `forensic-checks.test.ts` asserting that the old asymmetric
read converter leaves1cent on an exact reversal pair. Updated that **historical
premise**, keeping an independent Math.round assertion of the old behavior and
adding exact current `[6,-6]` cancellation. Crucially added a3-line `[5,5,-10]`
source-balanced entry at1.1, whose independent converted `[6,6,-11]` still has a
1unit residual: forensic validation must still report source-balanced. Existing
truly unbalanced/draft/duplicate checks retained. No forensic production rule or
allowance changed. Forensic/project/FX neighbors15PASS, fulltypes/touchedlint pass;
new-head CI pending. Prior332-per-currency evidence excludes this added fixture.

## New P1 review4932740373 — rounding cache invalidation (supersedes old unfiltered-cache claim)

Valid new finding after d5297d65: the read-time signed FX rounding correction
changes **account balances, gross credit/debit buckets and retained earnings**,
not only label buckets. Earlier statements that all old snapshots remain safe
for unfiltered reads are withdrawn. A pre-change snapshot must never seed a
new-semantics delta, regardless of whether labels were requested.

Added optional JSON payload `homeRoundingVersion`, current1, at the single
`snapshotFromEntries` producer (build, transactional rebuild, year close and stock
close all use it). `freshSnapshot` now rejects missing/different rounding versions
for **all** consumers, including the direct balance-route metadata caller. The
existing label markers remain an additional labelled-read requirement. Old
rounding snapshots fall back to full recompute until rebuilt; both normal rebuild
paths select them through the existing shared plan. No timestamp inference,
posting mutation, new DB column/migration or separate cache builder.

Actual PostgreSQL regressions in USD/JPY/KWD restore a pre-change cache holding
EUR-.05 at a half-minor tie: expense-5/cash+6/earnings+5 versus correct-6/+6/+6.
Both read scopes recompute exact account/earnings/gross/label figures. Rebuild
upgrades once then reports no work; current snapshots read zero historical rows.
A real reversal delta cancels both accounts/earnings/every label, both with a
rebuilt cache and after restoring the **wrong old cache** in front of that delta.
Actual HTTP production rebuild and non-command job each upgrade rounding-only
old snapshots idempotently, even when both label markers already exist.

Pinned d5297d65 snapshot suite6PASS/3FAIL,0skip; repaired snapshot/command/closing/
report/Flo matrix **70PASS eachUSD/JPY/KWD Pacific/Auckland**,0fail/0skip.
Currency/auth inventory gates18PASS; fulltypes3GiB/touchedlint/diff pass.
Logs `/tmp/ai4-p1-snapshot-before.log`, `/tmp/ai4-p1-matrix-{USD,JPY,KWD}.log`,
`/tmp/ai4-p1-gates.log`, `/tmp/ai4-p1-types.log`. Fresh Atlas atd5297d65:
`/tmp/ai4-snapshot-review-atlas.jsonl`, owner/test impacts inspected. No overlapping
open PR on these4files in the checked35PR snapshot. CI/final-head re-review pending;
no certification claim or self-merge.
