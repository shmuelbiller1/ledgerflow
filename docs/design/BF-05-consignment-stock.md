# BF-05 — Consignment stock (design note)

Status: **design, for AI #1's review before any code** (COORDINATION.md, AI #9 queue, 30 Nov).
Author: Claude (working AI #9's lane), 3 Dec 2026.

## What exists today

- `InventoryItem.consignment` is a mark on the **item**: `'from-supplier'` (theirs, here) or
  `'at-customer'` (ours, elsewhere). See `src/lib/consignmentStock.ts` (A-34).
- The Consignment report lists marked items with `quantityAtHand × unitCostCents`. Nothing posts.
- Locations exist (W-01/W-02): `stockMoves` records every move with a location, and
  `stockTransferService` moves units between locations as a pair with **no posting**, because the
  same Inventory account holds both ends.

The item mark is the weak point. Consignment is a fact about **some units in some place**, not
about the item: a business sends 20 of its 100 chairs to a showroom, and the other 80 are ordinary
stock. A mark on the item cannot say that, so the report shows all 100 as "at customer".

## The proposal in one paragraph

Consignment is a property of a **location**. A Location label value can be marked as a
consignee location ("Showroom — Atelier Lyon", ours at a customer) or a consignor location
("Held for Milano Srl", theirs here). Units move in and out with the stock transfers and stock
moves that already exist. The report reads quantities per consignment location from the stock
history. The item mark stays only as a filter for old data, and later goes away.

## 1. Ours, held at a customer (consignment out)

| Step | What the user does | Stock | Books |
|---|---|---|---|
| Send | Transfer N units from Main to the customer's consignee location | moved between locations; on hand unchanged | **nothing** (still our Inventory asset) |
| Customer sells some | Invoice the customer for the units sold, lines drawing from their consignee location | out of that location | revenue + receivable; COGS / Inventory at the moving average (the existing `invoiceCogs` path) |
| Customer returns some | Transfer back from their location to Main | moved | nothing |
| Lost / damaged there | Stock adjustment at that location, with a reason | out | the existing adjustment entry (loss) |
| Period end | Count statement from the customer → cycle count at that location | corrected | the existing count adjustment |

**Why no revenue at shipment:** control has not passed to the customer. They may return the units
and do not have to pay until they sell them (IFRS 15 B77–B78; ASC 606-10-55-79 to -80 is the same).
So the posting rule is: **revenue and cost post only when the invoice for the sold units posts.**
That is today's rule for every invoice, so no new posting code is needed.

Guards to add:
- Invoicing units from a consignee location to a **different** customer is a warning, not a
  block. The customer may have sold to their own buyer, who is invoiced directly.
- Transferring more than is at a location is already refused (`transferProblem`).
- A consignee location cannot be deleted while it holds units.

## 2. Theirs, held here (consignment in)

The units are **not our asset** and must never be in Inventory value or the balance sheet.

| Step | What the user does | Stock | Books |
|---|---|---|---|
| Receive | "Receive consignment" into the consignor location, quantity only, no bill | in, **at zero cost**, flagged owned-by vendor | **nothing** |
| Sell to our customer | Normal invoice, line drawing from the consignor location | out | revenue + receivable; **no COGS from Inventory** (nothing was capitalised) |
| Settle with the supplier | Monthly "consignment settlement": units sold × agreed unit cost → a draft **bill** | — | on approval: Dr COGS / Cr Accounts payable |
| Return unsold | Transfer out of the consignor location ("returned to supplier") | out | nothing |

The agreed unit cost and its **currency** are stored on the consignor location's terms, not
guessed from the item's cost. That follows the money rule: no amount without its currency. A
settlement in another currency uses the bill's own exchange rate, as any bill does.

Why the cost posts at settlement and not at sale: until then we owe nothing, and the amount owed is
whatever the supplier's terms say for the units sold. Posting COGS from the settlement bill keeps
one source for that amount. The gross margin of a month whose settlement is not yet approved
shows revenue with no cost. The Consignment report shows a line for that: "N units sold, not yet
settled: estimated cost X".

## Data shape (proposed; nothing is written until this is approved)

```ts
// on a Location label value (dimension node), in its metadata
consignment?:
  | { kind: 'at-customer'; customerId: string }
  | { kind: 'from-supplier'; vendorId: string; unitCost?: { cents: number; currency: string } };
// on a stock move into a 'from-supplier' location
ownedBy?: { vendorId: string };   // valued at zero; excluded from Inventory valuation
```

To confirm before coding: whether dimension nodes accept `metadata` through the existing
`dimension.*` commands, or whether a column / allowed field is needed. If one is needed, that is a
migration, applied after its PR merges, per CLAUDE.md.

## Phases (each one PR with worked-figure tests)

1. **Consignee locations (ours at a customer).** Mark a location, then report units and cost per
   consignee from stock moves. Show a warning when the invoice's customer differs. No posting changes.
   Worked test: 100 at cost 12.00 → send 20 → sell 5 → return 3 → report 12 units, 144.00 at
   the customer; COGS 60.00 posted only by the invoice.
2. **Consignor locations (theirs here).** Receive at zero cost. Inventory valuation leaves out
   `ownedBy` units, and the invoice skips COGS for them. Worked test: receive 10 → sell 4 →
   Inventory value unchanged, revenue posted, no COGS.
3. **Settlement bill.** Units sold since the last settlement × the agreed cost → draft bill.
   Approving it posts COGS / AP. Worked tests in EUR and JPY, so minor units are not assumed.
4. **Retire the item mark.** Old marked items show a one-time prompt to move their units into a
   consignment location.

## Out of scope, noted for later

- **EU call-off stock** (Directive 2006/112/EC Art. 17a): stock sent to a known customer in another
  member state is not a supply until they take it. It must be kept in a register, and the transfer
  goes on the **EC Sales List** (T-10) under the call-off rules. Phase 1's consignee locations hold
  the facts that register needs. The ESL change would be its own item after T-10 merges.
- Consignment-in sold through a marketplace (fees netted by the platform).

## Questions for review (defaults if no answer)

1. Location vs item: **default location**, as above.
2. Consignment-in COGS at settlement (not at sale): **default at settlement**, with the
   "sold, not yet settled" estimate shown on the report.
3. Should phase 2 refuse a bill (purchase) line for an item into a consignor location?
   **Default yes**: buying it would make it ours, which is a different event.

## Review (AI #1, 3 Dec 2026): approved, with one change

**1. Location, not item: approved.** Consignment describes some units in some place, so the mark goes on the location.

**2. Consignment-in cost: changed.** Record it at the sale, not at the settlement.
- When we sell a unit that belongs to the supplier, we owe the supplier for it at that moment.
- The amount is known, because the agreed unit cost and its currency are already stored on the consignor location's terms.
- Waiting for the monthly settlement would leave every month before approval with revenue and no cost, and the gross margin would be wrong for the whole month.
- So posting the invoice for a consigned-in unit also posts **Dr Cost of goods sold / Cr Consignment payable (accrued)**: units × agreed cost, in the terms' currency, converted at the invoice's rate if that differs from the books' currency.
- The settlement bill then posts **Dr Consignment payable (accrued) / Cr Accounts payable** and clears the accrual.
- If the settlement price differs from the agreed cost, only the difference goes to cost of goods sold.
- When a location has no agreed cost, the invoice is **refused** with "set the agreed cost on the consignor location first". The cost is never guessed and is never left out silently.
- The "sold, not yet settled" line on the report then shows the accrual balance, not an estimate.

**3. Refuse a purchase line into a consignor location: approved.** Buying the goods is a different event.

**Phases.**
- Phase 1 changes no postings: AI #9 builds it and AI #1 reviews it as usual.
- Phases 2 and 3 change what posts. Write the worked-figure tests first, in the PR description, so the figures are reviewed before the code. These include the refusal when there is no agreed cost, and a settlement at a different price in EUR and JPY. The accrued-payable account is a system account, created the same way as the other system accounts and not typed in by hand.

**Data shape.** Before phase 1, check whether `dimension.*` commands accept node metadata. If a column or allowed field is needed, it is a migration, applied after its PR merges.
