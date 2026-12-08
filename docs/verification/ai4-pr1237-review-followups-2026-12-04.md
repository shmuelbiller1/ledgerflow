# AI #4 — PR #1237 accounting and delivery review follow-ups

Branch: `arena/6bfff051-ledgerflow`. This supplements the earlier PR evidence; it does not certify a deployment or a live mail/tax provider.

## Review changes

- **4842965841 — complete posting coordinates.** Consignment accruals retain invoice-line project/property/entity/location and item/vendor/source references. Settlement clearing, COGS variance, tax and AP are allocated from the authoritative source payable coordinates, including canonical split allocations. The final AP control balances each coordinate, avoiding independent-rounding penny imbalances.
- **4842965851 — immutable stock ownership.** Holdings and receive/return checks filter by vendor. A rack with supplier-owned historical moves cannot change supplier even at zero holdings; an invoice reversal therefore cannot turn A's restored units into B's stock. Canonical and aliased locations are checked.
- **4842965865 — historical cost and FX.** Reposting retains original unit cost/terms currency/base amounts in cohorts. Additional units use current terms; reductions consume original cohorts deterministically. Currency-changing additions require a separate sale instead of mixing terms. Existing ledger entries are reversed, not rewritten.
- **4842965928 — transactional credit issuance.** The issuance transaction re-reads invoice eligibility, customer, currency and aggregate issued credits. Standalone credits remain distinct. Real PostgreSQL SERIALIZABLE overlap permits one full credit and refuses the other with 409.
- **4842965938 — durable dunning.** A deterministic workspace/invoice/step claim commits before sending. Provider idempotency keys are supplied where supported. Pending/ambiguous outcomes block automatic replay. After 15 minutes, only a workspace owner can record provider evidence and reconcile delivery or authorize another attempt. Recovery uses the existing invoice-email protocol endpoint, is bound to the claim's invoice and is exercised over HTTP; mail transport is a test double, not live-provider acceptance.

## Worked figures

- JPY: six units at ¥2,200 accrue ¥13,200. Changing current terms to ¥3,000 does not reprice those six. A seventh unit makes ¥16,200; reduction to five preserves ¥11,000. The corresponding KWD figures are 132.000, 162.000 and 110.000 KWD.
- EUR terms in USD books: six × EUR22 × 1.10 = USD145.20 remains USD145.20 after terms become EUR30 and FX becomes 1.25. A seventh unit adds USD37.50, giving USD182.70. Five original units retain USD121.00. Unchanged units retain EUR terms after the rack's current currency changes.
- Source coordinates weighted 1:2 allocate a three-minor-unit accrual as 1 and 2. Both +1 and −1 minor-unit settlement variances retain account totals and zero net at every project × entity × property × location coordinate, in JPY and KWD.
- Real PostgreSQL concurrent credit drafts: two ¥10,000 (or KWD100.000) credits against one invoice issue exactly ¥10,000 (or KWD100.000) in aggregate; one succeeds, one returns 409.

## Executed locally

All SQL migrations were applied to an isolated PostgreSQL 17.12 test instance. No production database was used.

- Latest targeted selection: **63 passed, 0 failed, 0 skipped** (A-185, A-70, BF-05, E-50, A-183, live concurrency/recovery, quality/currency/refusals, authorization inventory and untested ratchet).
- Separate live SEC-13(j)/inventory/concurrency/consignment/dunning selection: **39 passed, 0 failed, 0 skipped**. Includes wrong-scope API keys and authenticated-role RPC RLS.
- Separate live SEC-2/SEC-5 selection: **10 passed** (workspace isolation, keys, step-up and outbound checks).
- Generated-command and server-source-boundary selection: **5 passed**. Final generated-command + built artifact/bundle selection: **19 passed**. Standalone source: **4,096,919/4,100,000 bytes**. No source ceiling was raised.
- Clean production build passed. Client gzip budgets: first load **316.1/360 KB**, all JS **3249.6/3300 KB**, max chunk **248.8/300 KB**, CSS **36.4/60 KB**.
- Standard root TypeScript check and touched-file ESLint (zero warnings) pass. Full ESLint completed with only the two existing allowed `any` warnings. An additional, non-CI `tsc -p tsconfig.node.json --noEmit` probe fails on unchanged Vite config inputs/target (TS6307/TS2802); this is not counted as a pass and neither config was changed.
- New Chromium receipt-entry/focus/escape regression: **1 passed**.

## Delivery protocol correction discovered by the broader suite

The full local run caught two additional command-migration assertions: a separate recovery URL would increase non-command write registrations. Removed that URL instead of increasing either ratchet or adding an exception. Recovery is now an owner-only state-machine operation on the existing invoice-email delivery protocol, with mandatory claim/invoice identity matching. For example, POST the following body to `/api/v1/workspaces/:workspaceId/emails/invoices/:invoiceId`:

```json
{"reconciliation":{"claimId":"the claim ID from the email log","sent":true,"evidence":"Provider confirms the recorded message was accepted"}}
```

This never sends mail. `sent: false` authorizes a later explicit send only after verified non-delivery. An active claim still cannot be released within 15 minutes. All three legacy email-protocol write sites remain visible to the unchanged command-migration ratchet; the protocol description now covers recovery.

Correction verification: **51 passed / 0 skipped**, including command-migration/protocol gates, live PostgreSQL concurrency/HTTP recovery (401/403/400/409/200), email delivery regression suites and both authz inventories. Root TypeScript and changed-file zero-warning ESLint pass. Both server artifacts were rebuilt; the generated/built-boundary selection is **19 passed**. The full broader run is still in progress; its initial two routing-policy failures are not misreported as a passing full suite.

## Browser limitation and CI handoff

The earlier CI screenshot changes came from an extra purchases-header button and invoice-row action. The purchases and sales list sources now match `origin/main` byte-for-byte. Receipt inbox is still reachable from **Record Bill → Receipt inbox**, and draft credit remains on the invoice detail page. The PR description must reflect those entry points.

The three existing screenshot assertions still differ locally with sandbox Chromium 158 (the lockfile's Playwright expects Chromium 159), missing externally fetched fonts and different system-font fallback. Inspected diffs affect text across shared chrome as well as the page, not only the feature. **This is not a local screenshot pass.** No screenshot, threshold, quality allowance, test skip or bundle ceiling was changed to mask a regression. Remote browser CI remains the authoritative check after the complete-batch push.

SEC-10 default-on remains an owner decision. Government tax/simulator integrations remain externally gated; none is claimed verified here.
