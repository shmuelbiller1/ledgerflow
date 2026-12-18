# 18 Dec 2026 — CR7 credit safeguard and SEC-1 continuation

On `arena/2296b56e-ledgerflow`, the legacy `/api/ai/process` and `/api/v1/ai/process` route now admits only `parse-receipt` and `read-document`. Authentication and workspace authorization precede provider use; payload fields are allowlisted; OCR uses the configured priced OCR model and the existing workspace reservation/settlement meter. Other legacy tasks return `LEGACY_AI_UNAVAILABLE` without a provider call or charge. Failed OCR calls settle at zero AI credits; provider-reported cost remains separate for reconciliation.

Assistant fallback now returns the combined first/retry traces, and the turn ledger persists those non-sensitive per-call traces, including missing-usage and provider-cost coverage. Reservation settlement uses the existing serializable transaction with workspace/user checks and replay protection. An unpriced successful turn keeps its known subtotal and only the remainder of its original temporary reservation; it does not create a permanent hold or invent a default price. If no markup is available, the partial trace is still recorded and the ordinary reservation is released without adding credits. A later fully priced, explicitly marked-up settlement can reconcile that partial row. Failed turns remain free.

Local verification used the disposable embedded PostgreSQL instance at `127.0.0.1:55432/ledgerflow_test`, not a hosted or live-provider deployment:

- Node 24.24.0 `tsc --noEmit`: passed; full ESLint: passed with the two existing warnings; currency scan: passed.
- Final AI/credit/OCR/protocol/readonly/privacy focused run: **48 passed, 0 failed, 0 skipped**, including the no-markup reservation regression.
- Final SEC-1/inventory/untested-entry ratchet run: **19 passed, 0 failed, 0 skipped**.
- The strengthened protocol test verifies both `/api/ai/process` and `/api/v1/ai/process`, the real OCR base64/mime/context/currency payload shape, removal of workspace/model selectors, successful and failed OCR metering, and three non-OCR tasks with no provider call or charge.

The authorization inventory was regenerated after reviewing the actual route and test diffs. The OCR route ID now reflects its single-quoted registration; the cited OCR, brain, payment, checkout, webhook and outbound associations were checked against their tests. The outbound client fingerprint was locally re-reviewed and stamped; this author review is not the required independent qualified audit.

Still open: full GitHub CI (including the pinned Chromium 159 visual shards), independent money/security/database review, real provider/Stripe settlement evidence, hosted resource measurements, and the owner decisions in #1423. No AI-pack checkout, durable purchased balances, live billing change, or issue closure is claimed.
