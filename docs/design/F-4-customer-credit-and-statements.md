# F-4: Credit balance per customer, and statements in the customer's currency

Status: design note written before the build (30 Dec 2026). This note is about one small branch on top of `main`.

## 1. What a customer's credit balance means

A customer's credit balance is money the customer has with the business that is not applied to an invoice yet. It has only two parts:

- **Unapplied overpayments and deposits:** posted payments received from the customer with money still not applied to an invoice or bill (`unappliedCents`). Draft and void payments do not count.
- **Open credit notes:** credit notes issued to the customer that are not draft or void and still have a remaining balance after credit applications and cash refunds.

**Unpaid invoices are not part of the credit balance.** An unpaid invoice is what the customer owes the business; credit is the opposite direction. The customer detail card still shows outstanding invoices separately.

The read model is pure and shared (`src/areas/reports/domain/customerCredit.ts`). It returns the total in the books' currency, split into payments and credit notes, with one dated row per item. Each item is converted at its own stored rate, the same rule the statement and the other customer reports use, so the total agrees with the receivables and customer-deposits accounts. No amount is posted or changed.

## 2. Where it shows

- **Customer page:** a new **Credit Balance** card next to Outstanding, Overdue, Lifetime Sales and Total Received Payments. A quiet line under it says it is unapplied payments and open credit notes only, and that unpaid invoices are not included.
- **Statement of account:** the existing statement screen, server JSON (`GET /api/v1/reports/statement`), PDF and e-mailed statement now show a customer's statement in the customer's own currency when the customer has one. The screen shows a short line naming that currency. When a rate is missing, the screen and the JSON say why the statement stays in the books' currency.

Vendors are unchanged in this branch. Customer and vendor statements share one code path, but only the customer side has a currency default today.

## 3. How a statement in the customer's currency converts

When a customer has a three-letter currency that is different from the books' currency, the statement converts into that currency. The rule is **the rate on the row's own date**:

- An invoice or credit note uses its **document date**; a payment uses its **payment date**.
- A document already in the customer's currency keeps its own amount. Nothing is converted twice.
- A document in the books' currency converts using the latest rate the workspace itself recorded for the customer's currency **on or before that date** (the existing `rateOn` rate history, built from documents already in the books). No live rate and no guessed rate is used.
- A document in a third currency uses its own stored rate to the books' currency divided by that customer-currency rate.
- Each row converts separately, half away from zero, using the existing minor-unit conversion. Totals add up the converted rows, so the statement's own arithmetic is exact to the minor unit of the customer's currency. Zero-decimal currencies (yen) and three-decimal currencies (dinar) keep their own digits.

**When a rate is missing:** the whole statement stays in the books' currency and a clear note names the customer's currency and the first date with no rate. The app does not convert some rows and leave others, and does not refuse to show a statement the business may need today. Nothing is posted, so no ledger value changes.

**What changes for customers with no currency of their own:** nothing. Their statement is exactly as before: the books' currency, on the screen, in the JSON, in the PDF and by e-mail.

## 4. Choices and safe defaults

These are recorded in [`docs/FOR_YOU.md`](../FOR_YOU.md) because they are the owner's money choices. The branch uses the safe default below until the owner says otherwise.

1. **Which rate for a statement in the customer's currency.** Default: the workspace's own recorded rate on or before each document's or payment's date. A live daily rate for documents kept in the books' currency would be a different rule and is not used.
2. **What happens when a rate is missing.** Default: keep the whole statement in the books' currency and say why. Alternatives are refusing the customer-currency view or converting only the rows that have a rate.
3. **Rounding difference and currency of the credit card.** Default: convert each row separately, half away from zero, and state the credit balance in the books' currency so it ties to the ledger. Converting the total once, or showing credit in the customer's currency, could differ by a minor unit or more and needs the owner's choice.

## 5. Scope and limits

- No database change, no new route, no new saved field. The customer currency field and the statement endpoint already exist.
- The statement screen, JSON, PDF and e-mail all call the same conversion helper and the same `computeStatement`, so they show one total.
- If the loaded lists on the screen are capped, the existing capped-list note still applies.
- Entity-scoped statements keep the same rules: scoping happens after conversion, and the excluded-payment note is in the statement's currency.
