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
| `date`, `description` | Optional. |
| `sourceAccountId`, `targetAccountId` | The account the money leaves from and the account it arrives in. Optional, but **pass them when the account matters**. Without them, each side uses the first account in its chart with the `cash` role or the `cash` subtype. |

Each entry has two lines:
- **Transfer leg:** the account above.
- **Clearing leg:** the company's intercompany clearing account, found by its `intercompany` role or a name
  containing "intercompany". If there is none, one is created: "Intercompany Due From …" (1300) on the sender
  and "Intercompany Due To …" (2300) on the receiver.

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
5. **The two entries point at each other.**
   - The sender's entry stores `targetTxId` and the receiver's stores `sourceTxId`.
   - `consolidation.verify` (`buildSelfProvingEliminations`) pairs the two sides **by those entry IDs**. It reports
     a side whose partner is missing (`unmatched_counterparty`) or a pair whose amounts disagree (`amount_mismatch`,
     see below).
   - Both entries also store `sharedIdentityHash` (`computeIntercompanyIdentityHash` in
     `src/lib/selfBalancingDimensions.ts`). It binds both workspaces, both entry IDs, the date, and both amounts and
     both currencies, and verify shows it on each pair.
   - Pairing does not use the hash, and verify does not recompute it. Two entries with different hashes still pair,
     so the hash is neither the pairing key nor a tamper seal.
   - The audit trail's hash chain does not cover this either. It is **tamper evidence** for the hash-chained audit
     records it is given, and only for the fields it hashes (who as a user id, the action, the record touched, the
     time, the details): an edit to one of those, or a gap in the sequence between records that are present, fails
     verification. Records from before chaining, and fields outside the hash such as the email, can change without
     a failure. It is not proof that the history is complete. `verifyAuditHashChain` (`src/lib/auditHashChain.ts`)
     accepts an empty log, and records cut from either end (or the whole log) leave a shorter chain that still
     verifies: a slice is checked from its own first record. Over every record of a workspace the chain starts at
     record 1, so the full check in Settings → Security → Audit evidence pack (and the lender certificate) reports a
     missing start; nothing can see the newest records removed. Anyone who can write the log can also recompute
     every hash. A head hash kept somewhere the books cannot rewrite, with its record number, shows that nothing up
     to that record was changed, removed or rewritten; it says nothing about records after it, which need a newer
     kept hash. The product does not keep one, but the evidence pack shows the head hash and its record number so
     an auditor can record it. The chain also does not compare audit records with the posted entries, so an entry
     edited afterwards leaves the chain valid.
6. **Period locks apply on both sides.** Inside the commit, each entry's date is checked against its own company's
   lock (`postingLock`), so a closed period in either company refuses the transfer.
7. **Nothing changes under it.** Both charts and both currencies are read again inside the commit. A change since
   preparation answers 409 "Reload and try again".

## The implied rate, and what consolidation reports

`targetAmountCents / amountCents` (adjusted for each currency's minor-unit digits) is the rate the transfer
actually happened at. `consolidation.verify` does **not** treat a difference from that rate as an FX gain or loss
today. It translates each side's clearing line into the reporting currency **only with the rates the caller
passes** (`exchangeRates`), and then:

| Situation | Status |
|---|---|
| Both sides already in the reporting currency, amounts equal | `matched_balanced` |
| A rate needed for either side was not given | `unsupported_translation`. Verification is blocked for that pair; nothing is reported as FX. |
| Rates given, translated amounts equal | `matched_balanced` |
| Rates given, translated amounts differ (even by a rounding cent) | `amount_mismatch`, with the difference as `discrepancyCents` |

So with cross-currency transfers, the caller must supply rates. Even then, a transfer made at a rate different
from the translation rate shows up as `amount_mismatch`, not as a separate FX line.

The two #1319 Phase 1A follow-ups are now implemented on main:
- consolidation resolves missing historical rates through `src/server/services/freeFxRates.ts` (explicitly supplied rates take precedence; unresolved currencies are quarantined rather than guessed),
- `consolidation.posteliminations` posts matched elimination journals through the ledger door, with deterministic ids, lock/access checks and a consolidation-only scope.

See [`MULTI_ENTITY_CUSTOMIZATION.md`](MULTI_ENTITY_CUSTOMIZATION.md) for the current Path A and Path B steps and limits.

## Tested by

- `src/tests/w12-gold.test.ts`: a USD parent and an EUR subsidiary; a management fee of 11,000 sent arrives as 10,000.
- `src/tests/main-path-group.test.ts`: holding → subsidiary transfers, including a retry with the same key.
- `src/tests/pricing-power-strategies.test.ts`: a cross-currency intercompany scenario.
