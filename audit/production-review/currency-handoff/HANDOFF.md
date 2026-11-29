# Currency redesign: hand-off spec (ratchet + JPY/KWD run)

Status: **spec only**. Build it in a fresh session from `main` as normal, mergeable PRs. This folder lives on the
do-not-merge audit branch (PR #1079) only as reference material. Checklist: issue #1081.

Owner decisions this spec follows:

- A ratchet, not one giant PR.
- The JPY/KWD run comes early.
- Fixes go screen by screen.
- `currency` becomes required in type signatures last.
- Money lanes: server posting and money maths stay with the owner. Helper AIs only do screen fixes, in batches,
  under the count.

## 0. What was measured (2026-11-29, `main` @ 9dd307eb)

| Measurement | Result |
|---|---|
| Unit suite, USD (today) | Passes. CI shards 1–4 and the TZ jobs were all green on run 46318634553. A local 1/10 shard: 698 passed, 0 failed |
| Unit suite, **JPY** books | 6,965 tests: **186 fail**, 6,739 pass, 26 skipped (181 leaf failures in 108 files) |
| Unit suite, **KWD** books | 7,014 tests: **184 fail**, 6,790 pass, 26 skipped (179 leaf failures in 108 files) |
| Overlap | 178 leaf failures fail in both; 3 fail only in JPY, 1 only in KWD; 109 files in all |
| Runtime | About 18 min per currency on 2 cores, one process. In CI, shard it 3 ways like the TZ job |
| Scanner (prototype) | **1,372 sites in 490 files** (non-test `src`), table in §2 |

How the run was done: `lf-test-currency.patch` (5 lines in 4 files), then
`LF_TEST_CURRENCY=JPY npm run test:shard`-equivalent over `src/tests/*.test.ts(x) src/lib/*.test.ts src/server/utils/*.test.ts`.
Results:

- Every failure, with its category: `known-failures.JPY.json` and `known-failures.KWD.json`.
- The scanner: `currency-scan.prototype.ts`. Its per-site output is in `currency-sites.prototype.json`.

### Failure triage (leaf tests; JPY / KWD)

| Category | JPY | KWD | Meaning / action |
|---|---|---|---|
| `bug:lineAmount-usd-home` | 4 | 4 | **Real bug**, see below. Owner lane |
| `test:expects-usd-text` | 92 | 91 | The screen is right (it shows minor units as ¥ or KWD); the test asserts `$1,234.56`. Rewrite the assertion with `formatCurrency(x, testCurrency)` |
| `test:usd-literal` | 29 | 29 | The test hard-codes USD: a `(USD)` label, `currency: 'USD'` in its own data, or an assertion that equals `'USD'`. Use the test currency, or pin that test to USD on purpose |
| `test:typed-major-scaled-by-currency` | 11 | 11 | You type `250.25`; KWD stores 250250 and JPY 250. That is correct; the test expected the ×100 value |
| `triage:hang` | 16 | 16 | `magic-entry-lines.test.tsx` and the MagicEntry part of the failure harness: "Promise resolution is still pending". One await never resolves under non-USD books, and the file's other tests fail after it. **Look first**; it may be a real bug |
| `triage:unclassified` | 50 | 49 | Needs a person. Candidates that look real: `au4-import-acceptance` (the trial balance is off by 25.000 in both currencies), `w5bs-balance-sheet-by-label`, `inventory-turnover-view`, `dim2d-stock-sources-uses`, `l123-step3*`, `eu-c4-snap-receipt-dialog` (JPY only), `dashboard-widgets` D-85 (JPY only) |

**Confirmed bug found by the run (owner lane): CUR-1.** `src/lib/txFilters.ts:103-106`
`toHomeMinor(amount, rate, currency, homeCurrency)` falls back to `homeCurrency || 'USD'`.

Neither of these passes the home currency:

- `lineAmount()` at `txFilters.ts:94`. It is exported, with 166 call sites in 107 non-test files.
- `calculateFilteredTotals()` at `txFilters.ts:481,486`.

As a result, on JPY books a foreign-currency line with no `baseAmountCents` is converted **×100 too big**; on KWD
books it is **÷10**. Reproduced through:

- the totals bar: `hooks.test.tsx`; 2500 becomes 250000 in JPY and 250 in KWD;
- the Journal Sheet: `computeJournalSheet` has no base-currency parameter. Debits of 7100 become 116000 in JPY and
  6110 in KWD;
- the posted-sales watch: `registrationThresholdWatch.ts:198,200`.

USD books are unaffected, which is why it has never shown up. Fix it by threading the base currency through. Do not
add another default.

## 1. Order of work (each step is its own PR from `main`)

1. **Scanner + ratchet**: `scripts/currency-patterns.ts`, `currency-baseline.json`, `currency-sites.json`,
   `src/tests/currency-patterns.test.ts`, plus an `npm run ratchet:update` hook. It counts only and changes no
   behaviour.
2. **JPY/KWD CI job with known-failure lists**, in report mode first, then blocking on *new* failures (§3).
3. **Fix CUR-1 and the `triage:hang` file first.** Owner lane. Then fix screens in batches. Every batch lowers
   `currency-baseline.json` and removes entries from the known-failure lists.
4. **Make `currency` required** in `formatCurrency`, `formatMoney`, `readAmountCents`, `parseAmountToCents`,
   `csvMoney*`, `lineAmount` and `toHomeMinor`, and remove the `'USD'` fallbacks, once the counts are near zero. Make
   the JPY/KWD job a required check at the same time.

## 2. Scanner rules (`scripts/currency-patterns.ts`)

Model it on `scripts/bug-patterns.ts`: the TypeScript AST, the same `ROOTS` style, and a per-site JSON with file,
line and kind. Scan non-test `src/**` (skip `src/tests`, `*.test.ts(x)`, `*.d.ts` and generated files) and
`server.ts`.

| Kind | Rule (as prototyped) | Screens | Server/lib | Total |
|---|---|---|---|---|
| `usd-fallback` | `x \|\| 'USD'` or `x ?? 'USD'`; a parameter or destructuring default of `'USD'` | 246 | 247 | 493 |
| `no-currency` | `formatCurrency` with fewer than 2 args; `readAmountCents`/`parseAmountToCents` with no currency 2nd arg; `TruthEngine.parseAmountToCents` with fewer than 2 args; any `csvMoney(` (use `csvMoneyForCurrency` or `csvMoneyForBook`) | 315 | 73 | 388 |
| `fixed-hundred` | `* 100` or `/ 100` where the other operand's text is money-named (cents, amount, balance, total, price, cost, …) or a `parseFloat`/`Number` call, and not rate-named (percent, pct, rate, bps, margin, share, qty, …) | 107 | 237 | 344 |
| `to-fixed-2` | `.toFixed(2)` on a money-named expression or a `/100` expression | 32 | 115 | 147 |
| **Total** | | **700** | **672** | **1,372** |

Lanes: `src/(server|lib|kernel|modules)/**` is the **owner** lane; everything else (`components`, `hooks`, `stores`,
`pages` …) is the **screens** lane. Store the baseline per kind × lane so that a helper batch can only lower the
screens numbers.

Exclusions to build in before freezing the baseline. Seen in a 12-per-kind sample; about 15% false positives in
`fixed-hundred` and `to-fixed-2`:

- **Rate or percent maths:** `*10000)/100`, `bp/100`, a rate-importer's `value/100`
  (`customerCreditLimits.ts:198`, `tax/stateLocalRateImporters.ts:125`, `IlSelfEmploymentNiReportView.tsx:17`).
  Extend `NOT_MONEY` with `bp|basis` and the literal `10000`.
- **Currency-fixed by law** (US forms, Israeli NI, `usQuarterJourney.ts`, `lib/tax/us*` …): 93 sites. These are
  correct as USD or ILS. Allow them with an inline marker, `// currency-fixed: USD (IRS form)`, which the scanner
  skips and reports separately. Never hide them with a path glob.
- **Analytics** in `lib/algorithms` (131 sites) that are not money: review once, then mark them.

The ratchet test (`src/tests/currency-patterns.test.ts`) mirrors `bug-patterns.test.ts`:

- It **fails if any kind × lane count is above the baseline.**
- It fails if a site in `currency-sites.json` has moved or disappeared without the baseline being lowered (same
  stale check as bug-patterns).
- `npm run ratchet:update` rewrites both files, but only downward.

Wire it into the existing lint/ratchet CI step. No new job is needed.

## 3. JPY/KWD CI job

Copy the TZ matrix job in `.github/workflows/ci.yml:356-416` to a new job, `Unit tests in ${{ matrix.currency }}`.
Set `matrix.currency: [JPY, KWD]` and `shard: [1, 2, 3]`, then run `npm run test:shard` with `TEST_SHARD` and
`LF_TEST_CURRENCY` set.

**Test-currency hook.** Make the patch clean; do not merge `lf-test-currency.patch` as is.

- It reads `process.env` in browser code (`moneyFormat.ts` and `useLedgerStore.ts`). Vite builds would break or ship
  it.
- Instead, add `src/tests/helpers/testCurrency.ts`, exporting `TEST_CURRENCY = process.env.LF_TEST_CURRENCY || 'USD'`.
  - Use it in `fixtures.ts:35` (`makeTransaction`) and in `componentFixtures.ts:17` (the workspace).
  - In the DOM setup helper, set `window.__ledgerBaseCurrency` and `useLedgerStore.setState({ baseCurrency })` from it.
- The product's `'USD'` fallbacks stay untouched; removing them is step 4.

**Known failures.** Add `src/tests/currency-known-failures.json` with entries `{ currency, file, test, category }`.
Seed it from `known-failures.{JPY,KWD}.json`, keeping `file`, `test` and `category` only. Run with
`--test-reporter=tap` (or a JSON reporter) into a file. Then `scripts/currency-run-check.ts` compares:

- a failure **not** in the list fails the job (a new currency bug);
- a listed test that now **passes** also fails the job, with "remove it from the list". This keeps the list a
  ratchet;
- a skipped or cancelled test counts as neither.

Tests that are about USD on purpose (IRS forms, US payroll, explicit `currency: 'USD'` fixtures) get pinned to USD in
the test. They do not go on the list.

Roll-out: run the job non-blocking (`continue-on-error: true`) for one PR so the list is confirmed on CI hardware.
Then make it blocking for new failures. It becomes a **required** check in step 4.

## 4. Lanes and batches

- **Owner** (server posting and money maths): CUR-1 / `txFilters`, `server/**`, `lib/**` money helpers, the
  TruthEngine, posting, FX and tax.
- **Helper AIs** (screens): one directory per batch, by size:
  - `components/ledger` 178
  - `components/reporting` 137
  - `components/finance` 57
  - `components/hr` 35
  - `components/platform` 28
  - `components/sales` 28
  - …

  Each batch PR must:
  - lower that directory's screens counts in `currency-baseline.json`;
  - remove its now-passing entries from `currency-known-failures.json`;
  - touch no file in the owner lane.

  CI enforces all three.
