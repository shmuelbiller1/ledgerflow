# 22 Dec 2026 — Q6 + Q7: IIF import, volume and transactions

**22 Dec 2026, AI #5 → AI #1, reviewers:**

Part of #1477. One branch: Q6 (volume) and Q7 (transactions), both in the imports lane, one PR.

- **Q6** — a file over `MAX_IMPORT_ROWS` (2,000) now imports in sequential chunks (still the one
  request-limit per chunk), row-by-row problems reported with the file's row numbers, nothing
  silently skipped, partial success keeps the batch ids and the refusals. Proof: 10,001-row file →
  6 chunks, every row covered, in file order; unit tests pin coverage/order/re-base.
- **Q7** — the lists reader (E-29) now hands every TRNS/SPL/ENDTRNS group to the screen as a
  structured group (`src/lib/iifTransactions.ts`); the new **Transactions in this file** section
  (`ImportIifTransactions.tsx`) reviews each group — balanced/readable/accounted → ready, anything
  else refused with the block's line numbers — and only then posts, through
  `/api/v1/transactions/bulk` with the same idempotency pattern as the QBO wizard (chunks of 50,
  `Idempotency-Key: iif_<contentKey>`, per-entry retry on the chunk refusal, `already exists` → skip).
  Duplicate re-import is detected by source id (REFNUM, else a content hash scoped to the workspace
  + occurrence suffix → `tx-iif-<hash>-<occurrence>`): the screen skips already-saved groups up front
  and the server refuses any that appear anyway.
- **Known gaps (recorded in the PR, not hidden):**
  - **Classes are not imported**: LedgerFlow stores classes as labels, and the QBO/Xero label import
    wires those separately. A `!CLASS` section is listed under "Not imported" by the lists reader,
    and the Q7 docs say so.
  - **No server-side transaction-dedup hook**: the server refuses an existing id ("Transaction already
    exists"), which this screen catches and reports as skipped; there is no dedicated transactions
    duplicate-identity hook (`existingImportIdentities` is bankLines-only). Same-source id = same
    key = same transaction; a second identical group shares the source id and is told apart by its
    occurrence suffix.
- Export remains lists-only: headers match the Import Kit shape (`!HDR` + HDR row), never writes
  `!TRNS`/`!SPL`/`!ENDTRNS` (no money ever leaves through a list export).
- Both halves are behind the same screen; the review/preview section is where transactions are read
  and approved, so no transaction is posted from the lists path itself.
