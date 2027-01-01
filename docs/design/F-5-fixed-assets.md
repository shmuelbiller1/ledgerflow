# F-5: Fixed assets — buy, depreciate, dispose

Status: **Proposed design for AI #1 review** (AI #21, 1 Jan 2027 — design only; no code, migration or database update in this branch).

Issue #2086, F-5 says: “Add a fixed asset (today only ‘place in service’).”

## 1. What the user sees today, and why it is wrong

The Fixed Assets screen already has an **Add asset** form. It saves only a register row through `record.save`
(`addEntity` falls back to `savePlainRecord`). It posts nothing. The form itself says: “Record the purchase
itself as a bill or a transaction to the asset account.” A source bill line fills the fields and keeps
`sourceBillId` / `sourceBillLine`, but does not claim the line or prove that a posted entry exists.

The only asset **command** that records an acquisition today is `asset.placeservice`: it moves an asset being
built from construction in progress to its asset account (`asset.undoplaceservice` reverses it). There is no
`asset.create`, `asset.update` or `asset.remove`. The connected assistant can call `record.save` for assets
(register only) and the existing life-cycle commands, so “add a fixed asset” cannot buy one and post the cost.

This is wrong because:

- the register can show an asset that the ledger does not, or one whose cost, date, accounts or labels differ from the books;
- the user must remember a second step (bill or transaction), which is easy to miss, duplicate or post with the wrong labels;
- two users can add the same bill line before either saves, since nothing claims it atomically;
- a new active asset written by `record.save` has no accounting entry and can be deleted without a trace; only assets that already have depreciation, a transfer, a disposal or a placed-in-service entry are protected.

Old assets already in the register without a purchase entry must stay readable and untouched.

## 2. What fixed assets must do

### Buy

Add one command, `asset.create`, with two sources:

1. **Direct purchase.** In one transaction, create the active asset and post one balanced entry: **debit the fixed-asset account, credit the chosen cash or bank account**. Require name, purchase date (not in the future), positive cost, asset account, useful life, salvage, method, depreciation expense account and accumulated account, plus any labels the accounts require. The entry carries the asset’s labels/company. The asset keeps `purchaseTransactionId`.
2. **From a posted bill line.** The bill already posted the purchase. `asset.create` links the new row to `sourceBillId` / `sourceBillLine` and the bill line’s posted transaction, and posts **no second entry**. It refuses a draft bill, a line not on a fixed-asset account, a cost that differs from the line’s net GL cost, or a line already claimed by another asset.

Supplier credit stays on a bill line; direct purchase is for money already paid from cash or bank. Construction in progress continues through the existing cost-addition and place-in-service commands; `asset.create` is for an asset going into service now.

### Depreciate

No formula change. `period.depreciation` runs once a month for every due active asset and posts one entry per
asset: **debit depreciation expense, credit accumulated depreciation**, with the asset’s labels. It sets
`accumulatedDepreciationCents`, `depreciatedThrough` and `lastDepreciationTransactionId`. An asset being built
does not depreciate. Depreciation starts under the existing rule (the month after purchase, or the
place-in-service date) and uses the register cost in the books’ currency.

### Dispose

No change to `asset.dispose` / `asset.undispose` or partial disposal. Disposal catches up depreciation,
removes cost and accumulated depreciation, records proceeds and gain/loss, and puts the result under the same
labels. Undo reverses the disposal, not the original purchase. Transfer, cost addition and place-in-service
keep their current behaviour.

### Edit, remove and undo

- **Metadata** (name, tag, location, warranty, insurance, maintenance, next service) stays editable through `record.fields`; no entry is posted.
- **`asset.update`** changes financial fields only while the asset has no accounting event (no accumulated depreciation, disposal, transfer, cost addition, partial disposal or placed-in-service entry) and the purchase date’s period is open. Cost, date, asset account, labels, currency or financing account changes void the linked purchase entry and post the corrected one in the same transaction; changing salvage, life, method, expense or accumulated account only changes the register, since no depreciation has run yet. If the purchase entry cannot be linked (old register-only asset), refuse the financial edit. After depreciation, transfer, disposal or place-in-service, refuse financial edits and point to cost addition, transfer, disposal or a correcting entry.
- **`asset.remove`** is allowed only while the asset has no accounting event. If it has a linked purchase entry, remove voids that entry and marks the asset `removed`; if it has no entry (an old asset), remove only hides the row and touches no ledger entry. Register, depreciation runs, reminders and history lists skip removed assets; the audit trail stays. **`asset.undoremove`** restores the row and re-posts the purchase entry (or does nothing to the ledger for an old unlinked asset). Closed periods refuse remove/undo when an entry would change.

## 3. How it shows in the books

| Event | Command | Ledger entry | Register change |
|---|---|---|---|
| Buy for cash/bank | `asset.create` | DR asset account; CR cash/bank account (entry carries purchase currency and rate) | new active row, `purchaseTransactionId` |
| Buy on a posted bill line | `asset.create` link | none — the bill entry is already there | new active row linked to the bill line and its transaction |
| Monthly depreciation | `period.depreciation` | DR depreciation expense; CR accumulated depreciation; asset labels | accumulated depreciation, `depreciatedThrough` |
| Sell or scrap (full or part) | `asset.dispose` | DR accumulated depreciation + proceeds + loss; CR asset cost + gain (existing rule) | disposal fields; part keeps remaining cost |
| Edit before any accounting | `asset.update` | void purchase entry, post corrected entry (if cost/date/account/labels changed) | updated fields |
| Remove | `asset.remove` | void linked purchase entry, if any | status `removed` |
| Undo remove | `asset.undoremove` | re-post the purchase entry, if there was one | active again |

Every entry uses the same labels as the asset, and the posting rules for those accounts still decide whether
the labels are complete. The register report can then reconcile cost, accumulated depreciation and disposals
to the ledger by account and label.

## 4. Files and areas that change

- **Commands and services:** `src/areas/assets/commands/assets.ts` (add the four commands to `ASSET_COMMANDS`), new `src/areas/assets/server/assetCreateService.ts` (and update/remove service or one shared service), registered in `src/server/commands/barrels/inventoryAndAssetCommands.ts`.
- **Routes:** new `src/areas/assets/routes/assetCreateRoutes.ts` mounted in `src/server/routes/workspaceRoutes.ts` for create, update, remove and undo; writers only (`owner`, `accountant`, `bookkeeper`), viewers read only.
- **Model and validation:** `src/model/operations.ts` (`FixedAsset`: `purchaseTransactionId`, `purchaseCurrency`, `purchaseExchangeRate`, `removed`, and the `removed` status), `src/areas/assistant/domain/recordKinds.ts`, `src/server/commands/plainRecordGuards.ts` and `src/lib/plainRecords.ts` (protect the new keys and stop plain saves changing money fields of an active asset); update generated command inventories through their normal generator, not by hand.
- **Reads:** `src/areas/assets/reads/` (`assetRegisterOver.ts`, `assetRegisterReport.ts`, `depreciationLedger.ts`, `assetHistory.ts`) and reminder reads skip removed assets and surface the purchase link.
- **Screen:** `src/areas/assets/ui/FixedAssetsView.tsx` — Add asset calls `asset.create` and shows the posting preview; add edit and remove/undo actions for permitted roles; strings in `src/locales/en/assets.json` (and matching locale files).
- **Database:** one migration adding the new assets allowed keys and extending the guard so direct `record.save` cannot write purchase/removal keys; no backfill. Do not run it in this design task.
- **Owner file:** `docs/FOR_YOU.md` carries the questions below with their safe defaults.

## 5. Tests that prove it

Existing tests that must stay green: `asset-disposal.test.ts`, `asset-disposal-ui.test.tsx`,
`asset-transfer.test.tsx`, `construction-in-progress.test.tsx`, `asset-play-postgres.test.ts`,
`asset-history-postgres.test.ts`, `asset-from-bill.test.tsx`, `audit-fa02-asset-from-bill-cost.test.ts`,
`asset-register-report.test.ts`, `asset-register-export.test.ts`, `l123-step4c-asset-register.test.tsx`,
`assets-inline.test.tsx`, `asset-metadata-persistence.test.ts`, `record-entries-postgres.test.ts` and
`e2e/agent3-assets-purchases.spec.ts`.

New tests:

- `src/tests/asset-create.test.ts` — command validation and role checks; direct purchase and bill-line link; labels; refusals for draft bill, wrong account, mismatched cost, claimed line and future date.
- `src/tests/asset-create-postgres.test.ts` — API route and database transaction; purchase entry balances; register, report and ledger agree every day; closed-period refusal.
- `src/tests/asset-create-ui.test.tsx` — screen Add asset posts through `asset.create`, preview shows the two accounts, edit/remove/undo dialogs work, viewer sees no actions and bookkeeper can buy.
- `e2e/asset-create.spec.ts` — the same buy/edit/remove/undo path through the real screen with the request boundary in place.

Money test plan (API and screen for each case):

- **Create:** buy one asset from a cash/bank account through the API and through the screen; one entry, register row and report line match. Buy again from a posted bill line; no second entry.
- **Edit:** before any depreciation, change cost, date, account and labels; old purchase entry is voided and the corrected entry posted. A metadata-only edit posts nothing. After depreciation starts, a financial edit is refused.
- **Remove and undo:** remove voids the purchase entry and hides the asset; undo restores it and re-posts the entry. Remove an asset with depreciation is refused. Closed period refuses both.
- **One old record:** an asset first saved by `record.save` with no purchase link opens, keeps its metadata edit, cannot have money fields edited, and remove/undo touches no ledger entry while it has no accounting.
- **One foreign-currency case:** buy a EUR 10,000 asset in USD books at rate 1.15: register cost is $11,500, the entry keeps EUR and the rate, and later payment exchange difference is not added to the asset cost. Keep existing JPY/KWD minor-unit checks green.
- Examples use five shops labelled **Location**.

## 6. Out of scope

Asset revaluation, impairment or component accounting; leases/right-of-use; automatic supplier bills or
payments; bulk import; changing depreciation, disposal, transfer, cost-addition or place-in-service formulas;
changing register/report/export layouts beyond skipping removed rows and showing the link; back-posting old
assets; and any database update in this branch.

## 7. Questions for the owner (safe defaults)

1. **Should Add a fixed asset post the purchase itself?** Safe default: yes — `asset.create` posts debit fixed-asset / credit cash or bank, or links a posted bill line with no second entry; supplier credit goes through a bill line.
2. **Which cost does a foreign-currency purchase show?** Safe default: register cost in the books’ currency at the purchase-day rate; the entry keeps its currency and rate; later payment difference is normal exchange gain/loss.
3. **When may money fields be edited or an asset removed?** Safe default: metadata always; financial fields only before any accounting event and only in an open period; remove voids the purchase entry and hides the asset with undo; after accounting starts, use cost addition/transfer/disposal or a correcting entry.
4. **What happens to old register-only assets?** Safe default: keep them unchanged with no back-posting; metadata edits work, financial edits are refused until linked to a posted entry or bill line, and remove/undo touches no ledger entry.
5. **May `record.save` still create a fixed asset?** Safe default: yes for legacy/import and construction-in-progress records; the screen and connected assistant use `asset.create` for a new active asset, and the register marks an asset with no linked purchase entry.
6. **Who may add, edit or remove?** Safe default: owners, accountants and bookkeepers (same as disposal and transfer); viewers read only; cost addition stays with owners and accountants.
