# Load test (C-20)

Measured 2026-10-07 on the local test database (PostgreSQL 16, no network), one workspace with 200,000 entries (two lines each) and 25 accounts. Run it again with `LF_TEST_DATABASE_URL=… npx tsx scripts/load-test.ts 200000 --write`.

| What | Result |
| --- | --- |
| Seeding 200,000 entries (one SQL statement) | 11.9 s |
| The app's query for the newest 20,000 entries, 1,000 a request, one after another | 20 requests, 689 ms in the database (first page 9.2 ms, last 54.7 ms) |
| The same, four requests at a time | 417 ms in the database |
| Size of those 20,000 rows | 6.2 MB of JSON before compression |
| Reading them in the browser (JSON parse) | 59 ms |
| Every account's balance from them (as the reports do) | 23.7 ms |
| All Data Health checks on them | 95.2 ms |
| Every account's balance over all 200,000 entries, worked out by the database | 270 ms |

What it means:

- Over the internet each request also waits for the round trip (about 50–150 ms to the hosted database). One after another, 20 requests add 20 round trips; four at a time, about 5. The app now asks four at a time.
- Later pages cost more in the database than the first (each skips the rows before it); at 20,000 rows that stays small.
- The browser holds at most 20,000 entries, newest first, and says so when there are more. Working every balance out in the database from all 200,000 entries took 0.3 s in this run (a first run on a cold database takes several times longer; the lines sit inside each entry's JSON). Reports over a workspace this size should get their balances from the database instead of holding every entry in the browser (L-123).

# Tax screens on 50,000 invoice lines (D-37)

Measured 2026-12-04 in the browser test environment (Node 22, jsdom, 2 CPUs), three runs of `npx tsx --test src/tests/d37-tax-load.test.tsx`. One Israeli workspace with two VAT registrations (Tel Aviv on the books, Eilat on the `world:eilat` label) and 10,000 March invoices of 5 lines each: 50,000 lines of ₪200.00. 5,000 invoices go to Haifa at 18%, 2,500 into Eilat (zero rate) and 2,500 are by the Eilat dealer in Eilat (exempt).

| What | Budget (`perf/budgets.json` → `tax`) | Result (three runs) |
| --- | --- | --- |
| Each line's tax worked out, as the invoice form does (`resolveLineTax`), and the invoice totals saved from it | 1,000 ms for the 50,000 lines | 379–448 ms (about 8 µs a line) |
| The VAT return for both registrations, as the VAT report screen does (`israelVatReturn`) | 250 ms | 25–36 ms |
| The VAT report screen opening on those 10,000 invoices (first render, figures on screen) | 1,000 ms | 58–74 ms |

The test also checks the answers, worked out by hand: Tel Aviv's taxable sales ₪5,000,000.00, output VAT ₪900,000.00, zero-rated sales ₪2,500,000.00 and ₪900,000.00 to pay; Eilat's exempt sales ₪2,500,000.00. A slow run fails the test. On a CI runner the limit is three times the budget, as for the report screens (R-5).

What it means:

- Line tax is the slowest part, and that is because there are 50,000 lines in one go. The invoice form resolves a few lines at a time, so this is the cost of re-checking a whole year's invoices, not of typing one.
- The return and the screen stay well under the 1 s report budget at this size.

# Bundle size per route (D-62)

`npm run bundle:routes` (after `LF_ROUTE_MANIFEST=1 npx vite build`) lists, for each of the 234 lazy screens in `src/config/registry.tsx`, what opening it first downloads on top of the first load: its own chunk, plus every chunk and stylesheet it imports statically that the first load did not already bring (gzip). A chunk shared by several screens counts for each, because each alone would download it. CI's build job writes the largest 30 to its job summary on every run.

Measured 2026-12-04 on this branch (first load 321.8 KB, as `check-perf-budgets` reports):

| Route (tab) | Downloads on opening (gzip KB) | Its own chunk (gzip KB) |
| --- | ---: | ---: |
| `intelligence` | 653.9 | 16.3 |
| `sales` | 589.8 | 30.8 |
| `purchases` | 553.8 | 22.7 |
| `ToolSandbox` | 521.1 | 4.9 |
| `PNLView` | 461.5 | 11.5 |
| `BalanceSheetReportView` | 450.7 | 11.9 |
| `SalesTaxByPlaceReportView` | 431.5 | 4.5 |
| `tax-liability` | 427.2 | 4.7 |
| `purchase-orders` | 422.9 | 10.1 |
| `month-end-close` | 409.8 | 20.2 |

What it means:

- A screen's own code is small (5–50 KB). Most of what it downloads is shared. The translation table `screenTranslations` (182.3 KB, every screen's English and Hebrew strings in one module) comes with 166 of the 234 screens, and `pageLabels` (84.4 KB) with 92. Recharts (`vendor-viz`, 121.3 KB) comes with the 13 chart screens.
- So splitting the three biggest screens on their own would save little. Splitting the translation table by screen would save up to about 180 KB on most of them. That changes how every Hebrew screen gets its strings (today they are read synchronously), so it is left for its own change. See the PR's questions for the owner.
