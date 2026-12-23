# QuickBooks Desktop IIF transaction import (E-54, #1477 Q7)

**Where:** Settings → Import data → a QuickBooks Desktop `.iif` file → the **Transactions in this
file** section (`src/components/platform/settings/ImportIifTransactions.tsx`). Code: `src/lib/
iifTransactions.ts` (reader), `src/lib/iifTransactionPlan.ts` (review/preview plan). The lists part
of an IIF file is untouched (E-29): lists never post, and this section is the only path that posts
transactions.

## What it is

An IIF file carries TRNS/SPL/ENDTRNS blocks for journals, invoices, bills and payments. This path
reads every block into structured groups (`parseIifTransactions`): it refuses any group whose
cells cannot be read (missing DATE/ACCNT/TRNSTYPE, unparseable amounts, SPL rows with no ACCNT,
a block closed by nothing) with the block's line numbers, and refuses a **transaction that does
not balance** — the TRNS amount and its splits' amounts must add up to zero — with the same line
numbers. The balance rule is kept per group, never globally.

Every group is then reviewed before anything is posted:

- the preview lists the first 20 groups (line, type, date, description, amount, account, and
  "Passed file checks" or the first refusal reason);
- refused groups are listed with their line numbers and reasons (never posted, never silently
  skipped, never guessed);
- a group whose account is missing from this workspace is refused — QuickBooks may auto-create
  missing accounts as bank accounts; this import refuses it instead, with the line number;
- no account is ever created here, and no type is ever guessed.

Approval posts through the existing bulk-posting route `/api/v1/transactions/bulk` — the same
route and idempotency pattern as the QBO migration wizard (chunks of 50 entries, Idempotency-Key
`iif_<contentKey>` per chunk, per-entry fallback retry, `already exists` refusals reported as
skipped). A group's lines are the TRNS line (account from the TRNS ACCNT) plus one line per SPL,
summing to zero; the transaction is dated from the file and carries the memo, payee, reference and
import metadata the file gave.

## Duplicate re-import

QuickBooks IIF carries no stable transaction id, so the stable id comes from the source itself —
the REFNUM when the file carries one, else a hash of the block's content (`transactionSourceId`),
scoped to the workspace and told apart by an occurrence suffix for identical blocks. The id feeds
the ledger entry id (`tx-iif-<hash>-<occurrence>`), so a re-import of the same file replays the
same ids: the screen skips them up front and reports them ("N of these transactions are already in
the books and will be skipped"), and the server refuses any that appear anyway — a duplicate is
never posted twice.

## Limits

- Unbalanced, unreadable and account-missing groups are never posted; fix the file and choose it
  again. There is no "import what you can" for refused groups — the file is reviewed whole.
- Classes are not imported: this app stores classes as labels, and the QBO/Xero label import wires
  those separately. A `!CLASS` section is listed under "Not imported (sections this import does
  not handle)" by the lists reader.
- Same-file duplicate groups are told apart by occurrence; two identical groups in different files
  of the same workspace are the same source and are detected as duplicates.
- The lists export never writes transactions (docs/IIF_LIST_EXPORT.md); this path is the
  companion reader, not a second export.
