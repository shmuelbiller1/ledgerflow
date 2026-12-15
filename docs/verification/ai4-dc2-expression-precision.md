# DC2 — round expressions once in the requested currency

AI #4, 4 December 2026. Follow-up audit while implementing DC1, PR #1366.
Author repair, not independent verification or a merged/closed queue claim.

## Defect and existing owner

`amountExpression.evaluateAmountExpression` evaluated exact BigInt rationals but
rounded them to cents. `TruthEngine.parseAmountToCents` then rescaled those
already-rounded cents: `KWD 0.001 * 1` became zero instead of one fil;
`JPY 1.499 + 0` became two yen instead of one. Negative half-yen used JS
Math.round rather than the evaluator's signed half-up rule.

The existing evaluator now accepts optional currency, scales the exact rational
by `10 ** currencyDigits(currency)`, rounds once, and checks the exact integer
against Number.MAX_SAFE_INTEGER before conversion. TruthEngine passes currency;
no parallel parser or expression engine. Default one-argument contract stays
cents. Flo `calculate` and practice `tryEvaluateAmountInput` have direct public
caller assertions retaining cents results. Grammar, length/depth constraints,
division-by-zero refusal, decimal-comma/grouping contract unchanged.

## Evidence

- New DC2 numeric regression against previous owner:7FAIL/3PASS.
- Pinned both owners to f5c3e1af, numeric+cash persistence:9FAIL/9PASS.
  Old owners wrote wrong durable KWD values as well as returning wrong numbers.
  Restored repaired owners immediately after control; no database mock.
- New regression covers USD signed half-up, JPY double rounding/negative tie,
  KWD one fil and signed half-fil, CLF four digits, positive/negative exact safe
  integer boundary and overflow, limits and default cents public callers.
- Cash suite now10 actual rendered cash in/out → production transactionRouter →
  PostgreSQL cases: initial6 decimal-comma, KWD1fil expressions in/out, JPY1yen
  expressions in/out. Verifies currency, exact persisted balanced lines. Cleanup
  also removes workspace quota-meter test rows, no quota gate bypass/stub.
- Final combined33-file matrix: **238PASS each USD/JPY/KWD**,
  `TZ=Pacific/Auckland`, zero failures/skips. Contains CUR1, DC1, DC2,
  exact-money/format/cash/stock/revalue/label/pivot/budget and real-PG snapshots.
  Logs `/tmp/ai4-money-reviewed-{USD,JPY,KWD}.log`;
  file list `/tmp/ai4-money-final-test-files.txt`.
- Command/Flo neighbors34PASS, zero skips, after snapshot review correction;
  full TypeScript check (3GiB) PASS; touched ESLint PASS; git diff check PASS.
- Prior DC1 RLS check passed; no new migration or RLS/role policy change here.

Controls: `/tmp/ai4-dc2-before.log`, `/tmp/ai4-dc2-pinned-before.log`.
Baseline Atlas impacts `/tmp/ai4-dc2-{amountExpression,amountExpression.test}.impact.json`;
direct evaluator consumers inspected and exercised, no caller API migration.

## Not claimed

No new browser E2E/hosted delivery. This is not a new decimal locale policy and
does not change the cents-only direct API consumers into currency-aware tools.
No independent final-head certification; CI and independent review still needed.
