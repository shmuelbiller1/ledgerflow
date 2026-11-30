# Currency follow-up: formatter contracts, screen coverage and mixed-rate assistance

Owner-requested follow-up to #1091, 30 November 2026. AI #19 (Arena).

## 1. Formatter contracts and mutation testing

`src/tests/money-format-contracts.test.ts` has literal, independently worked expectations for USD, JPY, KWD and CLF. It covers the public formatter/parser API rather than computing expected results with the application's formatter:

- Explicit and browser/workspace currency; explicit settings override workspace display preferences. Backend `formatMoney` remains independent of browser context.
- Positive, negative, accounting-style, zero, missing and nonfinite amounts; exact sign text for inflow/outflow.
- Locale selection, malformed locale fallback and the 64-character boundary; invalid-currency fallback.
- Zero-, two-, three- and four-decimal scales for display, chart values, major-unit formatting and decimal inputs/exports.
- Safe-integer decimal boundaries, padding, rounding, Arabic/Persian digits, direction marks, NBSP, grouping, decimal-comma input, incomplete input and rejected typos/arithmetic.

The suite is **included in `scripts/test-money-mutation.mjs`**: ordinary unit tests alone would not improve the configured mutation runner. No mutation operators were excluded, no survivors suppressed and no existing thresholds reduced.

Measured focused result: **336 killed / 389 mutants = 86.38%**, with **53 survivors**, zero timeouts and zero errors. This is a substantial improvement on the reported 8%, **not** a claim of complete coverage or correctness. Reproduce with `npm run test:mutation:money-format`; the focused configuration fails below **85%** and leaves the existing four-file configuration intact. Raw JSON/HTML reports remain generated artifacts under ignored `work/mutation/`.

The new contracts found and fixed `formatDollars` using two-decimal scaling when an omitted currency should use the open JPY/KWD books. Explicit currencies and the backend formatter retain their contracts.

## 2. Previously dollar-pinned files

Keep the original USD worked examples intact, and run **two additional explicit book cases per file**, even in ordinary default-currency test runs. Shared case literals are in `helpers/currencyBookCases.ts`; expected 12,345 minor units are `¥12,345` and `KWD 12.345`, not results obtained from the product formatter.

| Test file | Additional JPY / KWD boundary exercised |
|---|---|
| `aging-views` | Part-payment subtraction, exact outstanding display, detail drill-through |
| `au4-import-acceptance` | Source CSV major-to-minor precision, actual trial-balance comparison, read-only acceptance |
| `bank-statement-import-ui` | Unsupported OFX precision refuses before import or AI parsing |
| `customer-quotes-view` | Proposal text uses the books' decimal exponent |
| `data-checks` | Imbalance finding displays the correct books minor units |
| `estimate-deposit-ui` | Exact deposit input, linked payment request amount and workspace |
| `fx-posting` | Foreign invoice converts once into yen/fils at its recorded rate |
| `fx-revaluation-ui` | Server preview's returned books currency controls its displayed amounts |
| `gross-margin-by-group-view` | Exact sales/cost minor units and independently worked 80% margin |
| `l123-step5c-query-and-years` | Minimum filter inputs scale to 12,345 minor units |
| `payment-method-flows-view` | Payment-flow totals retain stored minor units |
| `payment-run` | Same-currency bill display, payment amount, allocations and workspace |
| `revenue-spread-ui` | Invoice spread amount input and exact request minor units |
| `sales-orders` | Remaining balance and part-invoice dialog agree on document precision |
| `spread-bill` | Bill spread amount input and exact request minor units |
| `top-parties-view` | Ranking and accessible trend figures use books precision |
| `vendor-returns-ui` | Returned goods' cost fills the credit input at the correct exponent |
| `vendor-withholding-report` | Payment figures use the workspace minor-unit display |

The new cases also exposed/fixed:

- `proposalText` formatting every currency as two decimals.
- Trial-balance acceptance parsing every source amount as cents. Its parser now accepts the supplied currency's precision, refuses fractional minor units and unsafe integers, and keeps the two-decimal default for legacy callers. The screen passes its books currency and scopes file reads to that workspace/currency. The file must be in the books currency; this is not an FX-converting import.

**Not claimed:** support for JPY/KWD OFX/QIF imports; they still refuse safely. The separately reported generic bank CSV parser issue is not resolved by the trial-balance fix.

## 3. Mixed-rate entry assistance — explicit approval, not automatic balancing

The manual transaction editor offers a proposed home-currency entry when a foreign-native draft balances in its own units but has different foreign rates and a nonzero home residual:

1. Show each source amount, its full recorded rate, proposed home amount and exact balancing line.
2. Require the user to choose an active income/expense gain/loss account belonging to these books and to check explicit approval. No account is guessed from a hard-coded ID or name.
3. On save, send balanced home-native amounts with complete `baseAmountCents` and one explicit exchange-difference leg. Preserve original account IDs, source amounts, currencies and rates in **entry-level** `metadata.exchangeDifference`. The existing write schema preserves that metadata; line-level metadata would have been stripped.
4. Recompute before saving. Amount/rate/account/date/workspace changes invalidate the approval; workspace/auth changes cannot carry a reviewed draft into other books. Viewer, document-backed and locked-entry protections apply. A pending save cannot be duplicated through Ctrl/Command+Enter; refusal keeps the draft open.

`settleHomeCurrency`, server posting and database balance rules are **unchanged**. An unassisted mixed-rate entry is still rejected. There is no tolerance increase and no automatic posting to a rounding account. Existing explicit home amounts and mixed already-home-native legs (rate 1) are not restated; same-rate rounding remains the existing settlement path. There must be room under the existing 100-line write limit for the extra line.

This assistance is specifically in the **manual transaction edit flow**. It does not add mixed-rate editing to every importer, document flow, journal-creation screen or API client. Document-backed entries must still be corrected through their source document.

Pure tests exercise gains/losses, reversals, USD/JPY/KWD home units, JPY/KWD source units, schema-surviving provenance, exact double-entry/home balance, invalid rates/precision, safe-integer boundaries and line limits. Component tests cover explicit approval, stale reviews, permissions, workspace switches, refusal and duplicate submission. Browser tests exercise desktop/phone geometry, keyboard approval, exact save payload, cancellation and focus return with an isolated authenticated editor fixture. These are not live database/provider acceptance tests.

## Verification scope

- Project Node 24: **36 test files, 299 passing tests per currency**, zero failures/skips in USD, JPY and KWD, including the affected tests and existing money/FX/fixture/ratchet regressions. Currency report checker accepts each run with zero allowances.
- Focused Stryker run and the new 85% formatter gate.
- TypeScript and changed-file ESLint with zero warnings; currency scanner ratchets decreased from 1,367 to 1,364 risky sites (two fixed-hundred and one fixed-two-decimal site removed).
- Seven isolated Chromium checks: USD/JPY/KWD at 1280px and 390px, plus Escape cancellation/focus return.

No new skips, known-failure allowances or weakened assertions. This follow-up does not claim a fresh full-suite/database run; those remain CI's responsibility. Changes involving shared money-adjacent helpers and the reviewed FX adjustment need AI #1's financial-owner review before merge.
