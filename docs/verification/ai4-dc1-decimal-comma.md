# AI #4 — PR-046 / DC1 shared decimal-comma repair

## Contract, scope and owner trace

Assigned queue item9 (#1322 / #1081 PR-046). The re-audit in merged #1355 showed
EUR `12,50`→125000, `0,99`→9900, `1.234,56`→123 in
`TruthEngine.parseAmountToCents`. This was not repaired by earlier currency-aware
callers. Baseline source at main7f38c8fe (same TruthEngine as CUR-1 commits).
Atlas impacts generated before edits against7f38c8fe; actual free-text consumers,
the main money parser and expression grammar traced. No overlapping open PR
changes TruthEngine or moneyFormat in the checked file snapshot. PR#1358/#1331
edit utils, but not these owners; utils' existing re-exports are unchanged.

**One authoritative separator rule:** existing AF-011 helper in `moneyFormat`
(now exported as `normalizeAmountSeparators`) interprets a trailing comma plus
**two digits**, including dotted grouping, as decimal. The helper's algorithm is
unchanged. `TruthEngine` now applies it to each numeric literal **before** removing
grouping commas, so expressions do not silently multiply comma amounts by100.
Arabic/Persian normalization still runs first. Decimal arithmetic, expression
parser/grammar, credit/debit suffixes, parentheses and currency minor-unit scaling
are retained. No eval, parallel locale heuristic or monetary storage system.

Examples by hand: EUR12,50→1250cents, EUR0,99→99cents,
EUR1.234,56→123456cents; JPY1.234,00→1234yen;
KWD12,50→12500fils; EUR12,50+0,99→1349cents.
Existing grouping `1,234` still means1234major units under AF-011; USD1,234.56
and KWD12.345 remain123456cents and12345fils. Currency is not a locale selector.

This is not a new completed-input/locale policy. In particular, ambiguous
one/three-fraction-digit comma forms retain the shared parser's existing
interpretation, rather than guessing that KWD implies a comma decimal. The
existing expression evaluator's precision/rounding policy is not redesigned.
Numeric HTML controls in other screens remain numeric controls; this patch does
not claim arbitrary pasted text is supported in every HTML number input.

## Meaningful consumer boundaries

New helper tests exercise four currencies, positive/negative, CR/DR,
parentheses, grouped/pasted amounts, arithmetic literals, Arabic digits,
plain/three-digit decimals, existing grouping, invalid text/grammar/division by
zero and OrZero behavior.

New DOM submit tests (four explicit currencies EUR/USD/JPY/KWD): Money In,
Money Out, credit refund and bank-line split. Verify actual outgoing amounts,
not only a display; bank split must reconcile to the bank line and the cash
journal is balanced. These boundaries are mocked and do not certify credit or
bank-split persistence/authorization.

**Six real PostgreSQL end-to-end cases**: actual typed Money In/Out dialog →
production `POST /api/v1/transactions` router → saved entry re-read by workspace.
EUR1250, JPY1234 and KWD12500 persisted exactly, with equal/opposite journal legs,
original currency and one row per workspace. No server mutation/authz/route code
is changed. The test uses the existing trusted middleware pattern for identity,
not a claim of a new ES256 authentication audit. Scheduled outbox drains are
awaited before fixture cleanup and DB termination.

## Red → green evidence

With exact baseline TruthEngine restored and all new fixtures present:
**27 FAIL / 0 PASS / 0 skips**, including wrong durable money amounts (not just
formatting). With the repair: **110 PASS each USD/JPY/KWD, Pacific/Auckland,
zero skips**. Fourteen files cover new27, existing AF-010/money contracts,
minor-unit/caller, cash model/view, transfer view, stock/revaluation view,
round-trip properties and exact parsing. Logs `/tmp/ai4-dc1-{USD,JPY,KWD}.log`;
red control `/tmp/ai4-dc1-pinned-before.log`.

Full TypeScript (Node24,3GiB heap), touched ESLint zero warnings, RLS and diff
checks PASS. The first real-route run exposed missing **already-merged** quota /
platform-grant migrations in the older local test database, not a parser defect.
Applied existing20261211010000/020000/030000/040000 and20261211120000/130000 to
**local test DB only**. The intermediate RLS failure on stale admin-authority
functions passes after those current-main migrations; no source/schema/gate
workaround. No new or edited migration, quality baseline or authorization rule.

Test commands: Node24 `node_modules/tsx/dist/cli.mjs --test` with `NODE_ENV=test`,
`SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic`, `LF_TEST_CURRENCY`,
`TZ=Pacific/Auckland`, `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_test`.
Author checks are not independent certification. New-head CI / independent money
review required. No new browser E2E, external service or broad security claim.
