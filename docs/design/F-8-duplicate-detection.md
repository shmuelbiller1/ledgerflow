# F-8 — Duplicate detection for bills, journal entries and imported bank lines

## What changes

Duplicate detection warns before money is recorded twice. It never refuses a save the person chose to make. The repeated invoice number path (AI #22, TB-14) is already handled and is not changed here.

### Bills

Saving a bill whose number the same vendor already has on a live bill shows a warning that names the existing bill (its number and date). The save still goes on. A bill that is void, cancelled or rejected does not hold its number, so that number is free again. The warning is not shown for a different vendor, for a different number, or when an existing bill is edited with its own number. Two genuinely different bills from the same vendor (different numbers) are not flagged.

The comparison reuses `sameBillNumber` from `src/lib/duplicateBills.ts`: case and spaces are ignored. This is the safe default recorded in `docs/FOR_YOU.md`.

### Journal entries

Saving an entry whose date and account-and-amount lines are the same as a live entry shows a warning that names that entry (its description and date). The entry still saves. Reversed, void and draft entries do not count. The check is a new pure helper in `src/areas/accounting/domain/duplicateEntry.ts`; no shared exact-entry helper existed on `main` (the existing duplicate algorithm is a broad forensics scan with a time window and description similarity, not an exact entry match). The form shows the warning as a live status, and saving also shows it as a warning message.

### Imported bank lines

The bank statement review reuses the existing shared helper `linesHadAlready` and `statementIdentities` from `src/lib/statementLines.ts` instead of a second matcher. A preview line is a likely duplicate when the books already hold a line with the same account, date, amount and description (case and spacing ignored). The row shows the reason, is not ticked, and stays unticked; the person may still tick it to import it. Importing the same file twice therefore adds nothing the second time unless a duplicate row is ticked. Existing posted transactions and stored bank lines both count as already in the books.

The review summary counts in plain words how many rows will be added, how many will be refused (a row with no valid date, description or amount), and how many duplicate rows will be skipped. English and Hebrew wording is added (Spanish too, because it is a menu language).

## Safe defaults written in `docs/FOR_YOU.md`

1. **Same description is part of the bank-line match:** yes, with case and spacing ignored.
2. **Bill-number warning is case and space insensitive:** yes.

## What does not change

- Invoice number warning (TB-14) stays as it is on `main` and in its own pull request.
- No database migration, no stored new field, no automatic skip or refusal of a bill or journal entry.
