# F-4: Credit balance per customer; statements in the customer's currency

Status: **Proposed design for AI #1 review** (AI #21, 1 Jan 2027 — design only; no code,
test or database change). Fits **F-0** (`ai21/f0-design-note`) and **F-3**
(`ai21/f3-design-note`) and builds on TB-3/TB-24 already on main.

## 1. Status on newest main (`c4d15a3f48`, 1 Jan 2027)

Issue **#2086** and both comments (last 31 Dec) leave F-4 unchecked:
**"Credit balance per customer; statements in the customer's currency."** The comments say
only foundations changed.

- **Statements in the customer's currency — done on main.** TB-3 (#2135) makes
  `computeStatement` use the customer's or vendor's currency when set, with the books'
  currency and a note when no rate is known. Screen, JSON, PDF and e-mail share it
  (`statementService.ts`, `StatementView.tsx`, `computeReports.ts`); tests
  `tb3-review-fixes-money.test.ts`, `tb3-receivables-postgres.test.ts` and
  `statement-currency-805.test.ts` prove it. The rate choice for home-currency documents
  is already a `docs/FOR_YOU.md` question; F-4 does not reopen it.
- **Credit balance per customer — still open.** TB-3/TB-24 count unapplied overpayments in
  aging and Data Health, and TB-2 labels the unapplied line at the payment rate. But
  `PartyDetailView` has four cards (outstanding, overdue, lifetime, payments), an
  `UnappliedPayments` panel lists only unapplied payments, and open credit notes live only
  in `CreditNotesView`. Online overpayments store an open `refundReview` with no customer
  screen to resolve it; `payment.creditrefund` refunds only credit notes.
- **TB-22 — already fixed and outside F-4.** It is ticked ("fixed in #2135"): bank-line
  re-import warnings, saved-rule suggestions and "already recorded" matching
  (`tb22-*.test.tsx`). F-4 does not touch bank lines or rules.
- **AI #3 branch, not main:** `origin/ai3/f4-customer-credit-and-statements` is unmerged
  (one commit, no open PR) and adds a credit read model plus per-row statement
  conversion. It is not on main, so this note uses the existing main statement rule.

## 2. What the user sees today, and what the rest must do

Today credit appears in pieces. Customer A owes 100.00, pays 150.00 and gets an open
credit note for 30.00. The customer page shows 0.00 outstanding and an Unapplied Payments
panel for 50.00; the 30.00 note is only on the Credit Notes screen. No screen shows 80.00
credit. The statement is already in the customer's currency when set, with credit only as
a lower ending balance. An online overpayment notice says "review for refund", but the
customer page has no card or action.

**Definition.** Customer credit balance = money held for the customer that is not applied
to an invoice: (1) unapplied parts of posted customer payments after allocations; plus
(2) issued customer credit notes remaining after applications and refunds. Draft, void,
reversed and unposted credit is excluded; unpaid invoices are debt, not credit; vendors
stay unchanged. Online overpayments count through their posted payment and show a
**Refund review** badge while `refundReview.status` is open.

**Where it shows.** A new **Credit balance** card and panel on the customer page, in the
books' currency at each item's stored rate, split Unapplied payments / Open credit notes.
Foreign items also show per-currency lines; currencies are never summed without a stored
rate. A missing rate stays in the item's own currency with a flag and is excluded from
the books-currency total, never assumed at 1. The statement keeps its TB-3
customer-currency view and must agree; aging, Customer Balance Summary and Data Health
reuse the same read model, not a second total. F-0's typed `party_id` and
`base_amount_cents` on `transaction_lines` are the ledger tie once F-0 lands.

**How it is used.** Credit applies only to open invoices of the same customer and
currency. Existing commands stay: `payment.apply` for an unapplied payment and
`payment.creditapply` for a credit note; the card lists each source with its action. The
auto-apply button stays credit notes only unless the owner says otherwise; no silent
application. Applying lowers credit and invoice due; credit-note FX and deposit rules
stay unchanged.

**On refund.** Credit notes keep `payment.creditrefund` (partial/full; DR A/R, CR cash;
`refundedCents`; reversal restores). For an unapplied payment, add a refund of only the
still-unapplied part: DR the holding account (Customer Deposits, else A/R), CR cash/bank,
dated on or after the receipt in an open period, same currency as the payment; post any
refund-day rate difference to the existing exchange gain/loss account. It lowers
`unappliedCents`/`unappliedBaseCents`, never touches the applied part, and is reversible.
A payment with a posted unapplied refund cannot be voided until that refund is reversed.
Using or refunding an online overpayment closes its open `refundReview` with the action,
date and entry.

**Old records.** No rewrite, backfill or migration. Old payments missing
`unappliedBaseCents` or a known currency stay in their own currency, flagged, outside the
books-currency total; old credit notes missing `remainingCents` use the existing fallback,
and a credit with no live posted entry is listed but not usable. Old review flags and
closed periods stay as they are.

## 3. Files, areas and open-PR overlap

- **Domain/read:** new `src/areas/accounting/domain/customerCredit.ts` (pure; reuses
  `unappliedPayments.ts`, `openAmounts.ts`, `currencyMinorUnits.ts`); new
  `src/areas/reports/server/customerCreditReport.ts`; read route in
  `src/server/routes/reportRoutes.ts` (`GET /api/v1/reports/customer-credit`). No new
  table or migration.
- **Commands/services:** new `src/areas/accounting/server/customerCreditRefund.ts`;
  command registered next to `payment.creditrefund` in `src/server/commands/payments.ts`;
  updates in `paymentApplyService.ts` (close review on use), `paymentVoidService.ts`
  (void guard) and `journalReverse.ts` (refund undo).
- **Screen/wording:** new `src/areas/accounting/ui/CustomerCreditPanel.tsx`; edit
  `src/components/common/PartyDetailView.tsx`; add English, Hebrew and Spanish wording in
  contacts/party-words locales. Statement files unchanged.
- **AI #3 open PR overlap:** **#2149** ("Customer balance after payments") touches three
  money files F-4 needs: `paymentApplyService.ts`, `paymentVoidService.ts`,
  `journalReverse.ts` (also `docs/FOR_YOU.md`). F-4 plans no change to #2149's
  `creditService.ts`, `statementService.ts`, `computeReports.ts`, `StatementView.tsx` or
  `aging.ts`. **#2146, #2147, #2148, #2153, #2158 and #2161** have no planned F-4 money-file
  overlap; #2161's `creditSource.ts` and bank-import statement wording stay unchanged.
  #2146/#2148 also edit `docs/FOR_YOU.md`. F-4 code starts only after #2149 or on top of
  it; this note changes no code.

## 4. Tests that prove it

**Must stay green** (all under `src/tests/`): `tb3-review-fixes-money.test.ts`,
`tb3-receivables-postgres.test.ts`, `statement-currency-805.test.ts`,
`statement-credits.test.ts`, `tb2-unapplied-rate-used.test.ts`,
`tb2-fx-label-spread.test.ts`, `payment-unapplied-books-currency.test.ts`,
`unapplied-payments.test.tsx`, `credits.test.ts`, `credit-refund-undo-postgres.test.ts`,
`sf-13-aging-open-credits-postgres.test.ts`, `int7-online-overpayment.test.ts`,
`party-detail-views.test.tsx`, `statement-view.test.tsx`, `credit-notes-view.test.tsx`, and
TB-22's `tb22-duplicate-import.test.tsx`, `tb22-saved-rule-suggestion.test.tsx`,
`tb22-preview-suggestions.test.tsx`.

**New tests with the F-4 build** (not in this note):
`src/tests/f4-customer-credit-postgres.test.ts` (API and real database, hand-worked
figures) and `src/tests/f4-customer-credit-screen.test.tsx`. Fixture: five shops labelled
**Location** (Location 1 to 5), Customer A, no real names. Each case runs through API and
screen.

- **Create:** pay 150.00 on a 100.00 invoice, issue a 30.00 open credit note; card shows
  credit 80.00 split 50.00/30.00; API and PartyDetailView agree; statement shows credit in
  the customer's currency.
- **Edit:** change a draft credit note before issue (balance changes only on issue) and
  change the customer currency (statement changes, books-currency card does not).
- **Remove:** delete a draft credit note; void an unapplied payment; apply/refund an item
  to zero; it leaves the balance and panel.
- **Undo:** reverse credit-note and unapplied-payment refunds via `journal.reverse`/undo;
  credit, `refundedCents` and `refundReview` return, with no double count.
- **Old record:** seed an old payment with no base amount/currency and an old credit note
  without `remainingCents`; shown read-only, own currency/flag where needed, no rewrite,
  closed month unchanged.
- **Foreign currency:** USD books, EUR customer: 50.00 unapplied at 1.10 (USD 55.00) and
  30.00 credit note at 1.20 (USD 36.00) show USD 91.00 plus EUR lines; apply/refund in
  EUR including a new refund rate; a JPY or KWD variant is hand-worked with minor units.

## 5. Out of scope

No change to statement conversion or the existing rate question; no new statement report;
vendor credits unchanged; no auto-created credit notes; no netting across customers or
currencies; no automatic refund or write-off; no rewrite of old records, migration or
database update; no TB-22 bank-line work; no code or test change in this branch. F-3's
company due lines carry no customer party and do not change customer credit.

## 6. Questions for the owner (safe defaults; also in `docs/FOR_YOU.md`)

1. **What counts?** Default: posted unapplied customer payments plus open/partly applied
   credit notes after applications and refunds; no draft, void, reversed, unposted, vendor
   credit or unpaid invoice. Add vendor credits or anything else?
2. **Card currency?** Default: books' currency at stored rates with per-currency lines;
   missing rate stays in its own currency and is flagged, never at 1. Want customer
   currency instead?
3. **One "Use credit" action?** Default: keep separate apply actions and never auto-apply
   unapplied payments. Should auto-apply spend unapplied payments too?
4. **Refund unapplied payments?** Default: yes — partial/full refund of only the
   unapplied part through a new command, same currency, holding account to cash, FX to
   exchange gain/loss, reversible. Or credit notes only, with a payment void?
5. **Online overpayment review?** Default: use or refund closes the open `refundReview`
   with action, date and entry; old flags stay until acted on. Require a separate
   explicit close instead?
6. **Old records missing rate/posting?** Default: no rewrite; own currency with a flag,
   out of the books-currency total; credit with no live posting not usable; Data Health
   attention only, not a month-end block. Should they block month-end?
7. **Statement display?** Default: keep the TB-3 layout and customer-currency rule; the
   card is on the customer page and must agree. Add a separate credit card to statements?
