# B-6: receipt → bill → payment → bank-line (read contract)

Issue #1207 (AI #6): receipts are attached to draft bills, and bank lines match transactions. What is
the reliable chain, and when may a screen say a receipt is **unmatched**? This is the contract; the pure
model that implements it is `src/lib/receiptBillLinkage.ts`, tested in
`src/tests/b6-receipt-bill-linkage.test.ts`. Its "a link counts only for the bill it names" rule is the one the
receipt checklist uses too (`receiptsByBill`), so the contract and the existing screen cannot drift apart.

## The chain, hop by hop

```
receipt file ──attached to──▶ bill ──settled by──▶ paymentAllocations row ──names──▶ payment
                                                                                     │ posts
                                                                                     ▼
                                                              ledger transaction (deposit account)
                                                                                     │ matched by
                                                                                     ▼
                                                                                   bank line
```

| Hop | Where it is written | Proven by the server? |
|---|---|---|
| receipt → bill | a `documents` row (the file record; written and read through the `documents` collection) whose stored data has `linkedCollection: 'bills'` and `linkedId: <bill id>` — the same rows the workspace-scoped attachment index (`loadAttachmentLinkIndex(workspaceId, ['bills'])`) returns; legacy `bill.receiptUrl` | yes (the link row) — a `receiptUrl` only says a file was recorded |
| bill → payment | `paymentAllocations`: one row per settlement, per document, with `sourceType` (`payment`, `creditNote`, `vendorCredit`, `writeOff`, `document`), `sourceId`, `kind` and a dated `amountCents` | yes |
| payment → bank | the payment's posted ledger transaction into its deposit account; the bank line carries `matchedTransactionId` pointing at that posting | yes |

The posting's id is stored on the `paymentAllocations` row (`transactionId`, written by `recordAllocation`), not
on the payment record: `paymentService` saves the payment without one. The model therefore reads it from the
settlement rows first and falls back to `Payment.transactionId` only for an older payment whose rows the caller
did not read. With neither, the bank hop is `not-checked` — never "unmatched".

Rules that follow, and that the model enforces:

1. **A receipt is evidence, never a book entry.** It reaches the books only through the bill, and only the
   bill's accept posts anything.
2. **"Paid" is the sum of the ledger rows, never a flag.** Partial payments are several rows; one payment
   covering several bills is several rows with the same `sourceId`; a void is a `reversal` row with a
   negative amount, not a deletion. Outstanding as of a day = the bill's total less the rows dated on or
   before that day. A bill has no deposit field (only invoices do), so no deposit is subtracted here.
3. **A bank line never points at a bill.** The bank moves money, so the match is always against the
   payment's posting. The chain reaches the bank through the payment, which is why a receipt → bill → payment
   can be complete while the bank line is still pending.
4. **Name nothing from a fingerprint and nothing from a file name.** A receipt's file name is shown as
   stored; it is never parsed for a vendor or an amount.

## When the answer is "not checked"

The model takes `complete: { receipts, allocations, bankLines }` from the caller, one flag per collection,
true only when every page was read. Then:

| Situation | `receipt.status` / `bank.status` |
|---|---|
| attachment index read in full and no link, and no legacy `receiptUrl` | `missing` / — |
| attachment index capped, paginated short, or failed, **and nothing positive was seen** | `not-checked` |
| a link row was already seen in a partial read, or a legacy `receiptUrl` is set | `attached` / — |
| allocation ledger and bank lines read in full, postings resolved, no matched line | — / `unmatched` |
| any of those missing, or a settling payment has no recorded posting | — / `not-checked` |
| a match was already seen in a partial bank-line read | — / `matched` |

Completeness decides only the *absence* answers. Positive evidence always wins: a link that was seen is a link,
and a matched line that was seen is a match, whatever the caps say — the flags can never turn a seen row into
"missing" or "unmatched", and a bill nothing has settled yet has no bank hop to report on at all.

Two cases the table above cannot cover on its own:

- **Undated settlements.** A `paymentAllocations` row without a date is money already in; it is counted on
  every asked day, rather than disappearing from every answer. Rows with a date count from that date.
- **A bill settled by its own posting.** "Mark as paid" in the bill's own editor posts the cash with the bill
  and writes no `paymentAllocations` row; the payment-ledger backfill writes a `document` row describing that
  same cash. The model reads the figure once, from the bill (`cashPostedWithDocumentCents`), dated with its
  payment date, and skips the `document` row — counting both would settle the bill twice. The bank hop then has
  no payment posting to look for, and stays out of the "bank unmatched" count.

A `not-checked` receipt is **not** counted in "receipts missing", and a `not-checked` bank hop is not
counted in "bank unmatched". The screen shows the two numbers apart (the receipt checklist already does
this with `attachmentIndexComplete`).

## Which bills are owed

Only an issued bill is an obligation (`BILL_IS_ISSUED`: pending, approved, unpaid, overdue, partially paid,
paid). A **draft, rejected, void or cancelled** bill is `not-payable`: its chain still shows its receipt and
what settled it, but it owes nothing and sits in no money or bank total (it is counted as `notPayable`). A bill
also begins to be owed on its own date: asked about a day before it, nothing is outstanding.

## What is not recorded yet

- A **pre-ledger payment** has neither allocation rows nor a `transactionId` on its record. The chain then
  reports the bank hop as `not-checked` rather than guessing the posting from amount and date. The payment
  ledger backfill command (`paymentLedgerBackfill`) fills the settlements; it does not write the posting id.
- **Plaid and statement lines** match through reconciliation commands, which write `matchedTransactionId`.
  A line that was *suggested* a match but not accepted has `suggestion` only and is not a match.
- **A receipt with no bill yet** (a photo uploaded before the bill exists) is not in this chain; it shows
  in the receipt inbox, and the chain starts at the bill it is later attached to.

## Access

Nothing here adds a route or widens access: the same workspace reads as the bills, the attachment index
and the bank lines. The screen that renders the chain is AI #6's lane.
