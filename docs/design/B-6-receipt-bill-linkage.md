# B-6: receipt → bill → payment → bank-line (read contract)

Issue #1207 (AI #6): receipts are attached to draft bills, and bank lines match transactions. What is
the reliable chain, and when may a screen say a receipt is **unmatched**? This is the contract; the pure
model that implements it is `src/lib/receiptBillLinkage.ts`, tested in
`src/tests/b6-receipt-bill-linkage.test.ts`.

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
| receipt → bill | `attachments` row with `linkedCollection: 'bills'`, `linkedId: <bill id>`; legacy `bill.receiptUrl` | yes (the link row) — a `receiptUrl` only says a file was recorded |
| bill → payment | `paymentAllocations`: one row per settlement, per document, with `sourceType` (`payment`, `creditNote`, `vendorCredit`, `writeOff`, `document`), `sourceId`, `kind` and a dated `amountCents` | yes |
| payment → bank | the payment's posted ledger transaction into its deposit account; the bank line carries `matchedTransactionId` pointing at that posting | yes |

Rules that follow, and that the model enforces:

1. **A receipt is evidence, never a book entry.** It reaches the books only through the bill, and only the
   bill's accept posts anything.
2. **"Paid" is the sum of the ledger rows, never a flag.** Partial payments are several rows; one payment
   covering several bills is several rows with the same `sourceId`; a void is a `reversal` row with a
   negative amount, not a deletion. Outstanding as of a day = the bill's total (less a deposit) less the
   rows dated on or before that day.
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
| attachment index read in full and no link | `missing` / — |
| attachment index capped, paginated short, or failed | `not-checked` |
| allocation ledger and bank lines read in full, postings resolved, no matched line | — / `unmatched` |
| any of those missing, or a settling payment has no recorded posting | — / `not-checked` |

A `not-checked` receipt is **not** counted in "receipts missing", and a `not-checked` bank hop is not
counted in "bank unmatched". The screen shows the two numbers apart (the receipt checklist already does
this with `attachmentIndexComplete`).

## What is not recorded yet

- An **older payment** may have no `transactionId` on its record. The chain then reports the bank hop as
  `not-checked` rather than guessing the posting from amount and date. A backfill of that field is a
  separate change; the payment ledger backfill command (`paymentLedgerBackfill`) already fills the
  settlements, not the posting id.
- **Plaid and statement lines** match through reconciliation commands, which write `matchedTransactionId`.
  A line that was *suggested* a match but not accepted has `suggestion` only and is not a match.
- **A receipt with no bill yet** (a photo uploaded before the bill exists) is not in this chain; it shows
  in the receipt inbox, and the chain starts at the bill it is later attached to.

## Access

Nothing here adds a route or widens access: the same workspace reads as the bills, the attachment index
and the bank lines. The screen that renders the chain is AI #6's lane.
