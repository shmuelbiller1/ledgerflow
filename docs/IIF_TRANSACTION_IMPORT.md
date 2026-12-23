# QuickBooks Desktop IIF transaction import (E-54, #1477 Q7)

**Where:** Settings → Import data → a QuickBooks Desktop `.iif` file → the **Classes in this file**
section (`src/components/platform/settings/ImportIifClasses.tsx`) and the **Transactions in this
file** section (`src/components/platform/settings/ImportIifTransactions.tsx`) of the same panel. Code:
`src/lib/iifImport.ts` (lists reader + `!CLASS` reader), `src/lib/iifTransactions.ts` (transaction
reader), `src/lib/iifTransactionPlan.ts` (review/preview plan). The list-shaped sections of an IIF file
(`!ACCNT`, `!CUST`, `!VEND`, `!ITEM`) are untouched here (E-29): lists never post, and this panel is the
only path that posts transactions.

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

## Classes (the `!CLASS` section)

The **Classes in this file** section above the transactions section reads the `!CLASS` section — every
class the file names (name, parent, description, file line) — and treats it as the books' **Class**
label, never as list records. Nothing is posted by this section. Preview runs through the same
`planLabelImport` the QBO/Xero importers use (`src/lib/labelImport.ts`): the count of values missing
from the books, the values already there, and the class rows that cannot be used (bad name, etc.).
Adding runs through `prepareImportLabels` (`src/lib/importLineLabels.ts`) with the same role gate as
the other label importers (new label values need an owner or accountant). Classes with problems are
refused whole — the books are never handed a class the plan cannot use. A class row with no `NAME` is
skipped with its line number by the reader; a row before the `!CLASS` column header is refused with
its line number.

The transactions section never reads the Class section: classes are the books' label, transactions are
posted by the transaction path, and no class value can leak into a transaction group.

## Limits

- Unbalanced, unreadable and account-missing groups are never posted; fix the file and choose it
  again. There is no "import what you can" for refused groups — the file is reviewed whole.
- Classes are the books' Class label, added as labels by the section above; they are not list records
  and are not part of the transactions path.
- Same-file duplicate groups are told apart by occurrence; two identical groups in different files
  of the same workspace are the same source and are detected as duplicates.
- The lists export never writes transactions (docs/IIF_LIST_EXPORT.md); this path is the
  companion reader, not a second export.
