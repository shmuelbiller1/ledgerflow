# AF-002 — per-label cent reconciliation (`spreadLabels`)

**Pinned revision:** `8df972dad7e9f282fad317e2c1a8939b9ef96aef`
**Reviewer:** AI #8, independent audit Pass A · **Date:** 2026-10-25
**Predecessor:** GitHub issue [#152](https://github.com/shmuelbiller1/ledgerflow/issues/152) (closed — one-cent per-label imbalance), fixed by the “balancer line” logic (`#152` comments in `TransactionTemplates.ts`).
**Outcome at the pinned revision:** original hypothesis **not reproduced** for reachable document posting; the latent defensive-contract gap AF-002-F1 was present. **Working-tree follow-up (2026-12-16):** AF-002-F1 is now fixed in `TransactionTemplates.ts`; focused tests and TypeScript pass. This follow-up is not yet tied to a committed/pinned SHA, and does not establish live database or production acceptance.

## Source blobs

| File | Git blob SHA at pin |
|---|---|
| `src/kernel/templates/TransactionTemplates.ts` | `0d286d8053c6ffdc2af16d2d72fd0fd3f63702c3` |
| `src/server/services/paymentService.ts` | (working tree at pin; `payeeLabels`, `documentLabelWeights`) |

## Independently worked example (the mission's own figures)

Two labelled revenue parts of $100.00 each; tax $36.00; discount $1.01; total $234.99.
Through `TransactionTemplates.buildInvoiceLines` (observed, then re-derived by hand):

| Leg | Label A | Label B | Hand check |
|---|---|---|---|
| Revenue (credit) | −10,000 | −10,000 | gross revenue = 23,499 + 101 − 3,600 = 20,000 |
| Discount (debit) | 51 | 50 | largest remainder of 101 over equal weights |
| Tax (credit) | −1,800 | −1,800 | 3,600 split evenly |
| A/R balancer (debit) | 11,749 | 11,750 | makes each label sum to zero |
| **Label trial balance** | **0** | **0** | entry total also 0 |

The largest non-revenue line (A/R) is reserved as the *balancer*: every other leg is split by
largest remainder and the balancer receives, per label, exactly the amount that closes that
label to zero. Because the entry balanced before the split, the balancer parts always sum to its
original amount when every other line belongs to a label group.

## Executed evidence

`src/tests/audit-af002-label-cents.test.ts` (9/9 passing on 2026-12-16):

1. The exact mission example with hand-worked per-account, per-label figures (above).
2. Three labels with a 1-cent discount and non-divisible tax (100 over three): all three labels
   close to zero; revenue 10,034/10,033/10,033, tax 33/33/34, A/R 10,066/10,066/10,067.
3. Labelled customer receipt (70/30 weights): cash and A/R split in the same proportions, both
   labels close.
4. Labelled bill with tax + discount (mirror signs): both labels close.
5. **Property test, 2,000 random invoice shapes** (1–4 labels, totals to 500,000 cents, optional
   tax and discount): entry sum = 0 and every label sum = 0 in every case.
6. Labelled customer payment with exchange-difference leg; both labels close.
7. Credit reversal preserves the invoice labels and balances each label.
8. Negative tax on a negative invoice total retains the reverse tax leg; document and label sums are zero.
9. Missing required tax account is rejected by the new balanced-document guard rather than returning an unbalanced entry.

The focused run also passed TypeScript and the related currency, report, algorithm and tax suites. This is unit/component evidence against mocked/local data, not live-database or production acceptance.

A separate 5,000-case property run on the kernel `allocateCents` (totals from −1,000,000 to
+1,000,000 cents, 1–6 weights including zeros) found zero sum violations: the parts always add up
exactly to the total, including negative totals.

## AF-002-F1 — non-positive tax/discount lines (fixed in working tree; acceptance pending)

At the pinned revision, `buildInvoiceLines`/`buildBillLines` emitted tax, discount, and retainage
legs only when the amounts were positive. A negative total with negative tax could therefore lose
the reverse tax leg and return an unbalanced set.

The working-tree correction makes those leg checks sign-aware and adds
`assertBalancedDocumentLines` to both invoice and bill builders. A missing required tax account
now fails closed instead of returning an unbalanced entry. The updated regression reproduces the
negative-total/negative-tax shape and asserts the reverse tax leg is retained and both document
and per-label totals are zero. The 2,000-shape property test remains green.

The production callers' existing positive-total guards and credit-note reversal route remain
unchanged. This closes the latent template contract gap in the code under test; live posting,
production data, and issue-status acceptance have not been verified here.

## Fallback path (also reviewed)

When a line carries a label outside the document's label groups, the balancer identity cannot
hold; the code detects `balancingParts.reduce(…) !== balancer.amountCents` and falls back to a
plain proportional split (documented in code). Probe with an extra zero-amount foreign-labelled
line: entry still balances and the foreign label keeps its own zero — acceptable, and the screen
contract for “not labelled” reporting is unchanged.
