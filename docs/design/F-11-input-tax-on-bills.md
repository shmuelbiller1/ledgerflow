# F-11 — Input (purchase) tax on bills

## What changes

A bill can carry the tax its supplier charged, the account that recoverable tax goes to, and whether that tax is recoverable. A bill with no tax keeps today's behavior: the same amount, lines and posting as before.

### Fields on a bill (no database migration)

Bills are stored as JSON documents in the existing `bills` collection. The new optional bill fields need no new column or migration; they are added to the bill model and schema, and the generated command schemas are regenerated.

- Existing tax fields are reused: `taxCodeId` / `taxRate`, `taxAmountCents`, `taxBreakdown`, `pricesIncludeTax`.
- New optional fields: `taxAccountId` (the tax account this bill posts its recoverable tax to), `taxRecoverable` (whether the tax is recoverable), and `taxRateName` (the tax code name shown in reports). Old bills without these fields keep today's automatic rule (`purchaseTaxClaimable`), so no old bill changes.

### Form and refusals

The bill form shows the tax it will post before saving: the net expense, the input tax (or that the tax stays in the expense), the account, and the bill total. The person can choose a saved tax code, type another rate, or type the tax amount as the supplier charged it. The form refuses with a clear message under the field or as a toast:

- tax above the bill total;
- a tax account that is not a tax account (validated with `isPurchaseTaxAccount` in the form and in posting);
- tax on a bill with no expense lines.

These checks live in one small pure helper in `src/areas/purchases/domain/billInputTax.ts`, reused by the form and `postBillLedger`. English, Hebrew and Spanish wording is added.

### Posting and reports

Posting reuses `TransactionTemplates.buildBillLines`, `purchaseTaxClaimable`, `claimableTaxCents` and the existing bill posting path:

- Recoverable tax: net expense is debited to the expense account(s), tax is debited to the chosen tax account as its own line, and Accounts Payable is credited the unchanged bill total. Debits equal credits.
- Not recoverable: no tax line; tax stays inside the expense, as today.
- `purchaseTaxClaimable` honors an explicit bill `taxRecoverable` value; old bills without it keep the existing country/tax-profile rule.

Because the posting already splits the net expense and tax account, profit and loss reads expense net of recoverable tax, the balance sheet keeps the bill payable and the tax asset, and the tax summary/tax return read input tax from bills beside output tax using the existing claimable rule. `taxAccountId` is honored in posting, and `taxRateName` feeds the tax summary's row name.

### Saved bill screen

The saved bill page shows the split: expense net of recoverable tax, input tax with its tax account, and the bill total. A non-recoverable bill says the tax is included in the expense.

## Safe defaults written in `docs/FOR_YOU.md`

1. **Recoverable is the default:** yes. A new bill's recoverable box starts checked. Old bills with no such field keep today's automatic rule.
2. **Tax account is chosen per bill with the books' input tax account filled in:** yes. The form fills the tax account from the workspace `tax paid` default when it is a tax account, otherwise the first purchase tax account in the chart.
