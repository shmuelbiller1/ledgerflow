# F-7 — Vendor on journal expense lines

## What changes

A journal entry line can now name a vendor, so a cost typed straight into the journal can appear in the vendor reports. The vendor is kept on the line (`vendorId`, and `vendorName` for display) in the existing `transactions` document. No new table or migration is needed.

- Only an **expense line** may carry a vendor: an account whose type is expense or cost of goods sold. A line on a bank, receivable, payable, asset, liability, equity or income account refuses a vendor.
- A journal line with no vendor is unchanged. Old entries stay valid.
- Invoice, bill, payment, credit and other source-document lines already name their party on the document; the form does not add a second vendor there.
- The server checks the rule when the entry is saved or edited, for the screen, the API and the assistant alike.

## Entry form, saved entry and details

- The new journal form shows a **Vendor (optional)** picker on each expense line. Choosing a non-expense account clears and hides it.
- A saved entry shows the vendor name on its expense line in the general journal and in the entry details.
- Editing an entry keeps the vendor and lets the person change or clear it on an expense line. Changing the line to a non-expense account clears it.
- Duplicating an entry copies the vendor with the line.

## Vendor reports

### Expenses by vendor

The vendor report keeps its current bill and vendor-credit figures exactly as they are. It also reads posted journal entries in the period and, for each expense line that carries a vendor, adds the line's amount in the books' currency to that vendor's gross billed and net spend. It does not add to the bill count. A vendor with only journal costs gets a row with zero bills. A journal line with no vendor adds nothing. A journal cost dated outside the period is left out, and tax and currency follow the same books-currency rules as the rest of the report.

### 1099 totals

The `1099-totals` calculation keeps its payment and bill figures exactly as they are. It also reads posted journal entries dated in the tax year. An expense line with a vendor is added to that vendor's total in the books' currency on the entry date. It counts the same way as a paid bill for the threshold and the total. A journal line with no vendor adds nothing. A vendor that is not marked as a 1099 vendor is still left out, as before.

## Money choices, with safe defaults

These are written in `docs/FOR_YOU.md` for the owner:

1. **Which 1099 box a journal expense falls into.** The current 1099 totals report has one total per vendor (1099-NEC box 1a rules from the dated threshold table), and bills feed that same total. **Safe default used now:** a journal expense with a vendor feeds the same 1099-NEC total as bills, classified by its expense account once box reporting exists for bills; no separate box is invented. Ask the owner if rent, royalty or attorney expense accounts should move to 1099-MISC boxes.
2. **Which year a journal cost counts in.** **Safe default used now:** the entry date, in the tax year that holds it. No payment date is required, so an accrual-style journal cost still counts in the year it is dated. Ask the owner if it should wait for a payment instead.

## Wording

English and Hebrew text is added for the vendor picker, the vendor column and the refusal message; Spanish is added too because Spanish is a menu language. A journal line with no vendor keeps the same wording and numbers as today.
