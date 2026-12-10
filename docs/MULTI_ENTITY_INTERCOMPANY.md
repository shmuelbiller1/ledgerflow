# Intercompany transfers between companies in different currencies

*Written 10 Dec 2026 for #1319 Phase 1A ("Cross-currency intercompany: confirm the arriving amount flow").*

This covers Path A: each company keeps its own workspace (its own books), and an intercompany transfer posts one
entry in each. The command is `journal.intercompany` (`src/server/commands/journalIntercompany.ts`). Its HTTP
door is `POST /api/v1/transactions/intercompany/post`, and the screen is **Intercompany**
(`src/components/finance/IntercompanyManager.tsx`).

## What the person gives

| Field | Meaning |
|---|---|
| `sourceWorkspaceId` | The company sending. It must be the workspace the command runs in. |
| `targetWorkspaceId` | The company receiving. It must be a different workspace, and the person must be owner, accountant or bookkeeper in it too. |
| `amountCents` | What leaves the sender, in **the sender's** currency minor units. It must be a positive integer. Direction is chosen by which company is the source, never by a negative amount (PR-024). |
| `targetAmountCents` | What arrives, in **the receiver's** currency minor units. Required only when the two books are in different currencies. |
| `date`, `description`, `sourceAccountId`, `targetAccountId` | Optional. Without accounts, each side uses its intercompany clearing account and creates one if missing ("Intercompany Due From …" 1300 / "Intercompany Due To …" 2300). |

## The rules (all enforced by the command)

1. **Each book must say its currency.** A workspace without `currency` is refused with 409 ("… has no currency
   set"). Assuming dollars would decide a real transfer for them.
2. **Same currency:** the receiver books `amountCents`. Any `targetAmountCents` is ignored.
3. **Different currencies:** `targetAmountCents` is required and must be a positive integer. Without it the
   answer is **400**, and the message names both currencies and the field to give. For example: "Acme keeps its
   books in USD and Acme Ltd in ILS: say how much arrives in ILS (targetAmountCents)."
   - **No rate is looked up or guessed.** The arriving amount is the one the bank actually delivered, so the
     person types it.
4. **The screen asks for both amounts.** When the chosen companies' currencies differ, a second amount field
   appears. Each amount is read in its own currency's minor units, and more decimals than the currency has are
   refused, never rounded (MU-01).
5. **Both entries carry one identity.** `computeIntercompanyIdentityHash` (`src/lib/selfBalancingDimensions.ts`)
   binds both workspaces, both entry IDs, the date, and **both amounts and both currencies** into
   `sharedIdentityHash`, which is stored on each entry.
   - `consolidation.verify` (`buildSelfProvingEliminations`) pairs the two sides by that hash.
   - It reports a side with no partner (`unmatched_counterparty`) or a pair whose amounts disagree
     (`amount_mismatch`).
   - It does not recompute the hash, so it is a pairing key, not a tamper seal. The audit trail's hash chain is
     the tamper evidence.
6. **Period locks apply on both sides.** Inside the commit, each entry's date is checked against its own company's
   lock (`postingLock`), so a closed period in either company refuses the transfer.
7. **Nothing changes under it.** Both charts and both currencies are read again inside the commit. A change since
   preparation answers 409 "Reload and try again".

## The implied rate and the FX difference

`targetAmountCents / amountCents` (adjusted for each currency's minor-unit digits) is the rate the transfer
actually happened at. Consolidation translates each company at the period's rates. Any difference between the
transaction rate and the translation rate is an FX difference, and consolidation reports it; it is not an error
in the transfer. Two other #1319 Phase 1A items (still open) cover this side:
- wiring rates from `src/server/services/freeFxRates.ts` into consolidation,
- posting elimination entries with `consolidation.postEliminations`.

## Tested by

- `src/tests/w12-gold.test.ts`: a USD parent and an EUR subsidiary; a management fee of 11,000 sent arrives as 10,000.
- `src/tests/main-path-group.test.ts`: holding → subsidiary transfers, including a retry with the same key.
- `src/tests/pricing-power-strategies.test.ts`: a cross-currency intercompany scenario.
