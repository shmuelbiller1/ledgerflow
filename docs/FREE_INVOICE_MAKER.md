# Free invoice maker and main invoicing: one path

_Updated 21 Dec 2026 (job 4)._

`/make-invoice` is a public entry point into the same invoice model as Sales → Invoices.

## What is shared

- **Model and draft**: `toInvoiceDraft()` (`src/lib/freeInvoice.ts`) produces a normal draft `Invoice`
  with the same v2 fields the main invoice form saves (`amountCents`, `lineSumCents`, `taxAmountCents`,
  `taxInclusive: true`, `taxVersion: 2`, `pricesIncludeTax: false`, `taxBreakdown`).
- **Line arithmetic**: `lineAmount()` calls `lineAmountCents()` from `src/lib/invoiceLines.ts`.
- **Tax**: `freeInvoiceTotals()` calls `documentTotals()` in `src/lib/taxCodes.ts` with
  `percentRateCode()`. The main form uses the same `documentTotals` and `customRateCode`. The tax
  percent display/storage helpers (`taxPercentShown`, `taxPercentStored`) are shared too.
- **Currency**: both forms use `WORLD_CURRENCIES` (`src/lib/currencyMinorUnits.ts`) and the same
  `currencyDigits()` minor-unit rules (JPY 0 decimals, KWD 3).
- **Numbering**: the maker's number is kept by `InvoiceModal` (`keepsOwnNumber`), as the printed
  invoice already carries it; a normal Sales invoice takes the next number from the workspace series.
- **Customer and due date**: `Sales.tsx` matches the typed "Bill to" to an existing customer or
  creates one, and the free-maker draft keeps the printed due date instead of customer payment terms.

## Moving into real books

- Signed in: "Save this and track who paid" stores the draft for that person and workspace and opens
  it in Sales as a normal invoice form. Saving uses the main invoice save, posting, PDF preview and
  email dialog.
- Guest: the draft opens in the sample company. If an unclaimed guest draft is still in this browser
  when the person is signed in and has a workspace, Sales shows **Open the free invoice in these
  books**; that explicit action claims it for the signed-in person and workspace (never automatic).
- Saving or closing inside the sample company does not copy sample-company data to a real account.

## Known gap (not changed here)

The public page has no server-side invoice record, so it cannot call the saved-invoice server PDF or
email routes (`pdfService`, `documentEmailService`) without adding a public upload/storage path. The
public page keeps browser print / save-as-PDF; after the draft is saved in a real workspace, the
main PDF and email paths apply.
