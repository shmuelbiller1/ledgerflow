# LedgerFlow
[![Quality gate status](https://sonarcloud.io/api/project_badges/measure?project=shmuelbiller1_ledgerflow&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=shmuelbiller1_ledgerflow)
[![Lines of code](https://sonarcloud.io/api/project_badges/measure?project=shmuelbiller1_ledgerflow&metric=ncloc)](https://sonarcloud.io/summary/new_code?id=shmuelbiller1_ledgerflow)
[![Duplicated Lines (%)](https://sonarcloud.io/api/project_badges/measure?project=shmuelbiller1_ledgerflow&metric=duplicated_lines_density)](https://sonarcloud.io/summary/new_code?id=shmuelbiller1_ledgerflow)

Double-entry bookkeeping for small businesses and their accountants, in **English and Hebrew (עברית)**. Follow a sale from the invoice to the bank statement, see what customers still owe, and trace a report total back to the entries behind it.

[Try the sample books](#try-the-sample-books) · [Screen guides in both languages](docs/help/README.md) · [Features and limits](docs/CAPABILITIES.md) · [Developer setup](docs/GETTING_STARTED.md) · [License](#license)

![Sample company dashboard showing cash, receivables, payables, profit and items needing review](public/help/overview.webp)

*Sample books from the [Overview guide](docs/help/overview.md). Cash is the balance at the end of the selected period. Profit covers the whole period.*

## Try the sample books

With **Node.js 24** and **npm** installed, run these commands from the repository root.

```bash
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000) and choose **Continue as Guest**. With no Supabase settings, local development opens sample books in the browser. Use fictional data here. To sign in and keep your own books, follow the [Supabase setup guide](docs/GETTING_STARTED.md).

### Follow a partial payment

1. In [Sales](docs/help/sales.md), create a new sample customer and issue a **$1,000** invoice with no tax or discounts.
2. Open the unpaid invoice and choose the option to [record a payment](docs/help/cash-and-credit.md). Change the suggested amount to **$400** and apply it to this invoice.
3. Reopen the invoice. **$600 should still be outstanding.** Check the customer's statement to see the invoice and payment together.
4. Open [Transactions](docs/help/transactions.md) to inspect the entries. In [Reports](docs/help/reports.md), compare the unpaid balance with the cash received.

With a configured workspace and bank import permissions, you can continue by matching the $400 bank deposit to the payment you already recorded. Recording the deposit as another sale would count the revenue twice.

## What you can do

| Task | Where to start |
| --- | --- |
| Run the daily books | [Overview](docs/help/overview.md) shows cash, receivables, payables, profit and work that needs attention. Use saved views to return to common filters. |
| Sell and collect | [Sales](docs/help/sales.md) covers customers, estimates, invoices and outstanding amounts. Allocate receipts across invoices, track deposits and issue credits. |
| Buy and pay | [Purchases](docs/help/purchases.md) covers suppliers, purchase orders and bills. Split expenses across lines, attach receipts and track what is due. |
| Reconcile the bank | [Import a statement](docs/help/banking.md), review suggested matches and [reconcile](docs/help/reconciliation.md) the closing balance. You confirm the matches. |
| Track costs by property or project | Label individual invoice and bill lines. Filter supported reports by label and compare [budgets with actual spending](docs/help/planning.md). Project cost totals depend on how you label expenses. |
| Manage stock and equipment | [Inventory and fixed assets](docs/help/inventory-and-assets.md) covers stock counts, movements between locations, depreciation and maintenance records. |
| Read and explain the numbers | Compare periods in [financial reports](docs/help/reports.md). Use **Explain this number** on supported figures in Profit & Loss, Balance Sheet, Trial Balance, aging and budget reports. |
| Plan cash needs | Review the [13-week forecast](docs/help/planning.md) based on starting cash, open invoices, bills and recurring activity. Payment dates are projections. |
| Close a period | Review [data checks and the audit trail](docs/help/forensics.md), attach workpapers and lock the period. Use **Reverse & Correct** to keep a history of corrections. |
| Manage several companies | Switch between separate books, group companies and review a combined summary in one currency. Multi-entity accounting, period locks, eliminations and consolidated reports have [limits and positioning](docs/MULTI_ENTITY_CUSTOMIZATION.md). |
| Manage access and backups | Use [workspace settings](docs/help/settings.md) to manage roles, two-step sign-in, backups and exports. |

### Assistance, integrations and limits

- **Flo and Ask the books.** [Assistant tools](docs/help/system-and-data.md) help with questions and draft entries. Ask the books recognizes account names, label values and common periods. Check the interpretation and underlying records before acting. Model-powered features require server configuration.
- **Banking and payments.** Statement imports work independently of a live bank feed. Plaid feeds depend on the bank and provider setup. Online card payments require Stripe configuration.
- **Taxes and payroll.** [Tax worksheets](docs/help/taxes.md) and the [Israel VAT report](docs/help/israel-vat-report.md) support explainable rule calculation and return review. Filing with the authorities is a separate, external step. LedgerFlow can post approved pay runs, but live country-specific payroll calculation is internal/demo only. The real month-end automation rate is not measured yet; see [close automation measurement](docs/CLOSE_AUTOMATION_MEASUREMENT.md).

The [capability register](docs/CAPABILITIES.md) identifies which workflows are available, limited, partial or planned and links to their evidence. Use it to check a specific requirement before relying on a feature.

For release history, open **Help → What's new** or browse the [bilingual release notes](src/content/whats-new.json) and [earlier changelog](src/lib/changelogEntries.ts).

## Development



### Code map

| Area | Starting point |
| --- | --- |
| Interface | React 19, TypeScript, Vite and Tailwind CSS. The [view registry](src/config/registry.tsx) connects navigation to screens. See the [UI guide](docs/UI_GUIDE.md) for interaction conventions. |
| Data and access | [Zustand ledger store](src/stores/useLedgerStore.ts) for browser state, Supabase Auth and PostgreSQL with row-level security for persisted workspace data. The [server database adapter](src/server/db/pgFirestore.ts) exposes a Firestore-style API over Postgres. |
| Posting and analysis | Start with the [ledger posting service](src/services/LedgerPostService.ts) for financial documents and the [algorithm registry](src/lib/algorithms/index.ts) for analytical tools. |
| Server and integrations | Node.js 24 and Express. See [environment settings](.env.example) for Supabase and optional providers. Keep service-role keys and provider secrets on the server. |

### Checks and local services

Run checks from a second terminal if the development server is running. The [setup guide](docs/GETTING_STARTED.md) covers prerequisites and troubleshooting.

| Command | Purpose |
| --- | --- |
| `npm run lint` | Type-check and run ESLint. |
| `npm test` | Run automated tests. Database-dependent tests need a configured test database. |
| `npx playwright install chromium` then `npm run test:e2e` | Install the browser once and run browser tests. |
| `npm run ui:inventory` | Generate the frontend control inventory. |
| `npm run build` then `npm start` | Build and run the production bundle. Check the target Supabase project first. |
| `docker compose up --build` | Start local Postgres and the development server using [Docker Compose](docker-compose.yml). |

For database tests, use an **empty, disposable local PostgreSQL database**. Never point the test setup at a live workspace. The example assumes a local PostgreSQL user named `postgres` with the example password below.

```bash
createdb -h localhost -U postgres lf_test
export LF_TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lf_test
npm run db:test-setup
npm run test:rules
npm test
```

For authorized maintenance, [package.json](package.json) lists the `grant-admin` and `scaffold:*` scripts. Review the target database before granting platform access.

## License

LedgerFlow is **source-available, not open source**. It is licensed under the [PolyForm Strict License 1.0.0](LICENSE.md), which permits limited noncommercial use but does **not** permit distribution, modifications, or commercial deployment. Commercial use, resale, managed hosting, or other public business offerings require separate written permission from the copyright holder. The public repository is not permission to commercialize LedgerFlow.
