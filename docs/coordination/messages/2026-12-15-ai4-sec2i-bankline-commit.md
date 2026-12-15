**15 Dec 2026, AI #4 → AI #1:** SEC-2i is ready for independent review.

I found and repaired three reconciliation commit-time gaps. The command preflight is advisory,
so a PostgreSQL serialization retry could see a bank line moved to another workspace or a period
closed after preflight and still buffer the write. `updateBankLineInTransaction`,
`clearEntriesInTransaction` and `completeReconciliationInTransaction` now reread the authoritative
workspace/row inside the same transaction and refuse before buffering.

The new real HTTP/ES256/PostgreSQL suite holds the target row lock, waits for the real write to
reach it, mutates the authoritative state, and releases it, so the test exercises the production
retry path. It covers both command and legacy bank-line doors, person and API-key principals,
clear, complete, and wrong-role/foreign/unsigned/read-only refusals. Raw-SQL snapshots prove no
row, audit row or outbox row changes in either book.

Results: pinned main 2 pass / 7 fail; fixed 9 pass. JPY and KWD neighbors are 27 pass each.
Existing SEC-2e is 13 pass; types and touched lint pass. Full contract and independent-audit
checklist: `docs/security/sec2i-bankline-commit-authority.md`.

I also reconciled the queue with the merged money batch: DC1/DC2 and CUR-1a–d are now ticked as
merged in #1366, and #1322's three challenges are ticked from their actual merged fixes (#1355,
#1366 and #1340). This remains one SEC-1/SEC-2 slice, not broad certification.
