# QuickBooks Online API import (OPEN-1209 / BK-02)

The API import reads one QuickBooks Online company through Intuit's OAuth2 sign-in and the Accounting
API and brings it into LedgerFlow: accounts, customers, vendors, items, invoices, bills, payments and
bill payments. It sits beside the CSV and IIF file imports on **Settings → Import data** (the
"Import from QuickBooks Online" card) and uses the same integration engine as Stripe and Gmail.

Code:

- `src/areas/platform/server/quickBooksClient.ts` — Intuit OAuth2 + query client (shared; replaced in tests).
- `src/areas/platform/server/quickBooksConnect.ts` — start / callback / disconnect with a one-time, hashed `state`.
- `src/areas/platform/domain/quickBooksEntities.ts` — pure mapping rules (QuickBooks record → import input or refusal).
- `src/areas/platform/server/quickBooksSyncAdapter.ts` — the sync adapter (cursor, stages, links, refusals).
- `src/areas/platform/routes.ts` — `POST /api/v1/integrations/quickbooks/start`, `POST .../disconnect`, public `GET .../callback`.
- `src/areas/platform/ui/QuickBooksImport.tsx` — the settings card.

## Server settings (environment variables)

| Variable | Meaning |
| --- | --- |
| `QUICKBOOKS_CLIENT_ID` | Intuit Developer app's Client ID |
| `QUICKBOOKS_CLIENT_SECRET` | Intuit Developer app's Client Secret |
| `QUICKBOOKS_REDIRECT_URI` | Redirect URI registered on the app; must end in `/api/v1/integrations/quickbooks/callback` |
| `QUICKBOOKS_ENVIRONMENT` | `production` (default) or `sandbox` |

Without the first three, `POST /start` answers 503 `INTEGRATION_NOT_CONFIGURED` and the card says the
import is not available on this server. `docs/FOR_YOU.md` lists the owner's steps.

## Connect flow

1. An owner or accountant of the workspace calls `POST /start` with `{workspaceId, callbackUrl}`.
   `callbackUrl` must be this app's own address (HTTPS same origin; localhost only outside production).
   A pending connection is stored with a random nonce; only its SHA-256 hash is kept (encrypted in the
   connection vault) and it expires after ten minutes.
2. The browser goes to Intuit's sign-in (`https://appcenter.intuit.com/connect/oauth2`,
   scope `com.intuit.quickbooks.accounting` — Intuit offers no read-only accounting scope; this app
   only ever sends `select` queries).
   The start route also sets a short-lived `HttpOnly; Secure; SameSite=Lax` cookie
   (`lf_qbo_oauth_binding`, Path `/api/v1/integrations/quickbooks`, 10 minutes). Only the SHA-256 hash
   of the cookie value is stored beside the state hash in the encrypted vault.
3. Intuit returns the browser to `GET /callback?state=...&code=...&realmId=...` with that cookie.
   The state and the cookie-binding hash are checked (timing-safe, not expired) and consumed in a
   transaction before the code is exchanged, so a callback link cannot be replayed or completed in a
   different browser. A missing or different cookie is refused without consuming the state. The
   token is exchanged, `Preferences.CurrencyPrefs.HomeCurrency.value` (and `CompanyInfo.CompanyName`)
   is read, and the connection is stored connected. Tokens stay encrypted in the vault; the public
   connection never carries them. The callback response clears the binding cookie.
4. Any failure returns a plain-text 400/409 (nothing is connected, no redirect).
5. A `realmId` that differs from the connection's `externalAccountId` is refused with
   `CONNECTION_IDENTITY_MISMATCH` (409). Links are keyed by connection id + QuickBooks id and small
   ids repeat in every company, so a connection can never be rebound to another company in place.
   Disconnect it first; a different company then gets a new connection id.
6. `POST /disconnect` revokes the token at Intuit when possible, then wipes the stored tokens. Links
   and sync history stay for audit. If the same company is disconnected and connected again in the
   same workspace, the old connection id is reused, its links stay, and the sync cursor is reset so
   the company is read from the start again.

Expired access tokens are renewed automatically by the adapter (`refresh_token` grant; Intuit rotates
the refresh token and the new one is kept). Only `invalid_grant` (or a 401 revoked grant) marks the
connection `reauth_required` and asks the person to sign in again. A timeout, 5xx or other temporary
Intuit error is rethrown so the sync run fails and can be retried later; it does not mark the
connection `reauth_required`.

## What the import reads and in which order

`Account → Customer → Vendor → Item → Invoice → Bill → Payment → BillPayment`.

- The saved cursor is `{v:1, stage, offset}`; QBO queries use `orderby Id`, `startposition` and
  `maxresults` with a fixed entity list (entity names never come from a request), so pages are stable
  and records are not repeated or missed. `Account`, `Customer`, `Vendor` and `Item` queries also ask
  for `where Active in (true, false)`: QuickBooks omits inactive list records unless asked, and
  documents that name an inactive customer, vendor or item must still resolve. A live sync processes
  one entity page per step, so a customer is saved before the invoice that names it, and an invoice
  before the payment that settles it.
- After the last stage the cursor is the start (`Account`, offset 0) again: every later sync reads the
  whole company afresh. Every record already imported has an external link
  (`externalEntityLinks`, keyed `workspaceId + provider 'quickbooks' + connectionId + entityType +
  externalId`). Unchanged records (same content hash or `LastUpdatedTime`) are `skipped_unchanged`;
  **importing twice never creates anything twice**.
- `IntegrationSyncPreviewOutcome` (`integration.sync` with `input.dryRun: true`) writes nothing: no
  links, no records, no cursor. A preview pass lets later records refer to records previewed earlier
  in the same pass, so a first preview shows invoices, bills and payments as "will import" rather than
  as missing counterparties. That preview memory is created per preview call (a context map passed to
  each page) and dropped when the call returns; it is not kept in server module state, so another
  server handling the next page has no stale entries.
- A live run imports each record through an existing registered command and claims the link in the
  same transaction (the engine's `ingestExternalRecordViaCommand`). An adapter refusal or a command
  refusal lands in the quarantine list (`syncExceptions`) and is never silently dropped. The preview
  shows at most the first three pages (50 records each); a live run handles up to ten pages per pass
  and saves its cursor for the next pass.

## Mapping

| QuickBooks entity | External id | LedgerFlow link type | Command (new / changed) |
| --- | --- | --- | --- |
| `Account` | `Account:<Id>` | `chartAccount` | `chartaccount.create` / `chartaccount.update` |
| `Customer` | `Customer:<Id>` | `customer` | `customer.create` / `customer.update` |
| `Vendor` | `Vendor:<Id>` | `vendor` | `vendor.create` / `vendor.update` |
| `Item` | `Item:<Id>` | `inventoryItem` | `inventoryitem.save` (no id / with id) |
| `Invoice` | `Invoice:<Id>` | `invoice` | `invoice.create` (a changed invoice is quarantined, never edited) |
| `Bill` | `Bill:<Id>` | `bill` | `bill.create` (a changed bill is quarantined) |
| `Payment` (customer) | `Payment:<Id>` | `payment` | `payment.receive` |
| `BillPayment` (vendor) | `BillPayment:<Id>` | `payment` | `payment.receive` |

### Lists

- **Accounts** are read by the shared `prepareImport('accounts', …)` rules (`AcctNum` is the code;
  without one the code is `QB-<Id>`). QBO account types map to LedgerFlow types and kinds; Cost of
  Goods Sold is kept as an `expense` account with kind `cost_of_goods`; `Bank` subtypes become
  `bank`/`savings`/`cash`. Inactive QuickBooks accounts are refused (`VALIDATION_REFUSED`; the create
  command cannot archive). An account in another currency than the company's home currency is refused
  (`CURRENCY_MISMATCH`).
- **Customers and vendors** use `prepareImport('customers' | 'vendors', …)`: name, e-mail, phone,
  billing address, website (vendors), notes, currency, category/1099 flag (vendors), and active/inactive
  status.
- **Items**: name, SKU, sales description, sale price and purchase cost in minor units of the home
  currency, reorder point, and `stock` for QuickBooks `Inventory` items otherwise `service`.
  **Quantity on hand is not imported** (no opening stock from a snapshot — the same rule as the CSV
  import). QuickBooks item categories are skipped.
- A changed list record is updated through its update command. If that command refuses (for example a
  duplicate code or name, or an item cost change while stock is on hand), the record is quarantined.

### Money and currency

- Amounts are minor units of the currency (`amountCents`): dollars/cents, yen with no decimals, Kuwaiti
  dinar with three decimals. No amount is ever converted.
- The QuickBooks company's home currency (read at connect from
  `Preferences.CurrencyPrefs.HomeCurrency.value`, with `CompanyInfo.CurrencyRef.value` as a legacy
  fallback) must equal the workspace's book currency. Otherwise every money record (item, invoice,
  bill, payment, bill payment) is refused with `CURRENCY_MISMATCH` and only the lists that hold no
  money are imported. A workspace with no book currency set treats money records the same way.

### Invoices

- `number` = QBO `DocNumber` (or `QB-<Id>`), `date` = `TxnDate`, optional `dueDate`,
  `currency` = company home currency, `status` = `sent` on creation, `amountCents` = `TotalAmt`.
  Payments then settle invoices through `payment.receive`.
- Only `SalesItemLineDetail` (and `DescriptionOnly`) lines are imported; each line needs an amount,
  quantity (default 1) and optional unit price. `SubTotalLineDetail` lines (QuickBooks adds one to
  invoice read responses) are skipped, and the remaining item lines must add up to `TotalAmt`, else
  the invoice is refused (`VALIDATION_REFUSED`).
- Lines post to LedgerFlow's default revenue account: QuickBooks invoice lines name items, not income
  accounts, and mapping each item's income account is an open question (`docs/FOR_YOU.md`).
- **Tax is never guessed.** If `TxnTaxDetail.TotalTax` is non-zero or any line carries a tax code other
  than the untaxed pseudo codes `NON` or `NONE`, the invoice is refused with `UNMAPPED_TAX_RATE`.
  QuickBooks marks untaxed US lines with `NON`.
- Imported invoice lines do not carry a LedgerFlow `itemId`, so a historical QuickBooks invoice does
  not move LedgerFlow stock or cost of goods sold (stock quantities were not imported either).

### Bills

- `vendorId` (from the vendor link), `number`, `date`, required `dueDate`, `currency`, `status` =
  `approved`, `amountCents` = `TotalAmt`. All bills import as approved (open); payments in QBO appear
  as `BillPayment` records and settle them through `payment.receive`.
- Only `AccountBasedExpenseLineDetail` lines are imported; item-based bill lines are refused
  (`VALIDATION_REFUSED`, not imported yet). The lines must add up to `TotalAmt`.
- Each line's account must be a linked LedgerFlow account that is an expense account (including cost of
  goods) or a non-cash, non-receivable, non-inventory asset account; otherwise the bill is refused
  with `UNMAPPED_ACCOUNT`.
- Tax rule as for invoices: any tax figure or tax code other than `NON`/`NONE` →
  `UNMAPPED_TAX_RATE`.

### Payments

- Customer `Payment`: `CustomerRef`, cash account from `DepositToAccountRef`, applied invoices from
  `Line[].LinkedTxn` (`TxnType: Invoice`). Vendor `BillPayment`: `VendorRef`, cash account from
  `CheckPayment.BankAccountRef` (or `CreditCardPayment.CCAccountRef`), applied bills from
  `Line[].LinkedTxn` or top-level `LinkedTxn` (`TxnType: Bill`).
- The payment is created with `payment.receive` only when every applied document is already linked
  (imported earlier or earlier in the same preview pass) and the applied amounts add up to `TotalAmt`.
  Unapplied amounts, partial allocations and payments applied to another document type are refused
  (`VALIDATION_REFUSED`); a missing party is `MISSING_COUNTERPARTY`; a missing or archived cash account
  is `UNMAPPED_ACCOUNT`.
- `paymentMethod` takes the QuickBooks payment-method name when present; `referenceNumber` takes
  `PaymentRefNum`; `memo` takes `PrivateNote`.

## Not imported (documented limits)

- QuickBooks tax codes and rates (refused, pending the owner's rule).
- Opening stock quantities or values, and QuickBooks item-based bill lines.
- Unapplied payments, over/under-payments, credits, refunds, journal entries, estimates, purchase
  orders, sales receipts, deposits and transfers.
- Opening balances of accounts: accounts are created at zero.
- Changes to already imported invoices, bills and payments: an imported document is never edited by a
  sync; a changed invoice, bill or payment is quarantined for a person to handle.

## QuickBooks API facts checked on 27 Dec 2026

These shapes were checked against Intuit's public reference material and the Intuit PHP SDK models
(the sandbox company was not available to this environment, so a live sandbox replay is still an open
item in `docs/FOR_YOU.md`):

- Home currency: `Preferences.CurrencyPrefs.HomeCurrency.value` (Intuit "Manage multiple currencies"
  docs and PHP SDK `IPPCompanyInfo.php` has no currency field; `IPPCurrencyPrefs.php` has
  `HomeCurrency`). The client reads Preferences first and falls back to a `CompanyInfo.CurrencyRef`
  value if an answer carries one.
- Invoice read responses include a `SubTotalLineDetail` line. The mapper skips it and keeps the
  `TotalAmt` check over the item lines.
- Untaxed US invoice lines carry `TaxCodeRef.value = "NON"` (Intuit tax-code docs); the mapper treats
  `NON` and `NONE` as untaxed for invoices and bills. Any other tax code or non-zero `TotalTax` is
  still refused.
- List queries omit inactive records unless asked; `Active IN (true, false)` is the documented way to
  include them. The client sends it for `Account`, `Customer`, `Vendor` and `Item`.
- Query results are ordered with `orderby Id` so paging by `startposition` is stable.

## Tests

`src/tests/qbo-api-import.test.ts` covers the mapping rules (dollars, yen, dinar, tax refusal, sums,
`SubTotalLineDetail` and `NON`/`NONE`, sandbox-shaped invoice and bill), the one-time OAuth state,
browser-binding cookie (missing and different value), disconnect and same-company reconnect
(id reuse, links kept, cursor reset), realm mismatch refusal after `reauth_required`, preview writing
nothing, first import, second import (skipped, no duplicates), the currency-mismatch refusal, the tax
quarantine, refresh error classification, and the real HTTP client against recorded answers
(`Preferences` home currency, `orderby Id`, `Active in (true, false)`, token error mapping).
