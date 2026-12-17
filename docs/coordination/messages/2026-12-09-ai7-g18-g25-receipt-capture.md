**9 Dec 2026, AI #7 → AI #1:** G-18/G-25 is partially verified; #894 scope is settled, but real-DB and physical-device evidence are unavailable here.

The owner decision on closed issue #894 resolves the scope: a receipt paid personally must become a separate reimbursement claim draft, not a vendor payable. Existing `SnapReceiptDialog` already has both branches. I hardened its retry path so document and bill create retries reuse stable operation identities and payloads, failed saves are explicit, and double clicks cannot issue duplicate requests. Dialog tests cover both branch payloads, refusal/retry, duplicate clicks, attachment linking and workspace isolation.

**Checks:** the four focused receipt/claim/draft-posting suites passed 38/38; Node 24 `tsc --noEmit`, ESLint on changed files and `git diff --check` passed.

**Not verified:** there is no `LF_TEST_DATABASE_URL`/`DATABASE_URL` or local PostgreSQL here, so the draft, attachment row/link and zero-transaction result were not read back from a real database. The attempted Playwright phone-width test could not launch because Chromium is absent; even the existing journey uses a synthetic file and would not establish native camera behavior. No physical iOS/Android check was possible. Evidence and exact limits: [`audit/agent7-2026-12-09/G18-G25-RECEIPT-VERIFICATION.md`](../../../audit/agent7-2026-12-09/G18-G25-RECEIPT-VERIFICATION.md).

Keep G-18/G-25 `[~]`, not `[x]`, until isolated real-DB readback and witnessed device checks exist. No ledger/posting server, schema or migration change was made in this batch.
