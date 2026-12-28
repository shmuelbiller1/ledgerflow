# AI #21: First page proof (28 December 2026)

Branch: `ai21/first-page` · pull request: #2047

The first page is a new page to try under Reports → My pages. It does not replace the opening page.
It follows idea B with the light top of idea A: Do this first (one line, one main button), Needs you (at most five, most urgent first, then Show all), How you stand (four figures in one strip with a fair comparison), Quick actions, and What was done. The mark "New: tell us what you think" opens the existing feedback window; "Back to My pages" returns in one press.

## How it is built

- `src/areas/reports/domain/personalPages/firstPage.ts` arranges official report answers only. It reads `profit-and-loss` for this year and the same dates last year (including its period `ratesUsed`), `books-overview`, `open-bills` and `open-invoices` (including whether documents exist), and `balance-sheet` for cash. Needs you holds only what is late or due within 7 days; many late invoices or bills are one group with the report `lateCents`. It never sums money a second way.
- `src/areas/reports/ui/FirstPageView.tsx` renders the page, uses the existing `who-did-what` command and existing undo commands, and makes no AI or credit calls. Signed in, it loads no full entries, invoices or bills collections: presence and rates come from the official reports. Guest mode runs the same report code locally from the made-up books; nothing is sent to the server, and a guest sees the same quick buttons as an owner.
- `src/server/services/registeredReportsService.ts` adds period `ratesUsed` to `profit-and-loss` metadata; `src/areas/reports/server/openDocuments.ts` / `openByDocument.ts` add `hasDocuments` metadata.
- `src/components/reporting/OwnPagesView.tsx` adds the trial card and the session flag. The Open late invoices / Open unpaid bills buttons open the normal Sales and Purchases lists with only late documents (open amount, due before today), oldest due date first, and a line above the list with Show all; Show all or opening the page from the menu removes the line. Obtaining those figures uses no changes in `Reports.tsx` or `RegisteredReportExplorer.tsx`, and `TanStackDataGrid.tsx` stays at 799 lines.
- Locales: `first-page` word area with English, Hebrew and Spanish files (Sales and other income / הכנסות / Ingresos, Refresh, corrected guest note, group lines, empty-book steps).

## Automated proof

Focused tests:

```
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test --test-force-exit --test-timeout=300000 src/tests/personal-pages-first-page.test.ts src/tests/personal-pages-first-page-screen.test.tsx src/tests/sales-purchases-states.test.tsx
```

Result: 31 tests, 31 passed (4 pure, 16 screen, 11 Sales/Purchases screen).

Existing personal-pages regression tests: 75 tests, 75 passed (`personal-pages-recipe`, `personal-pages-guest-mode`, `personal-pages-keep`, `personal-pages-review`, `personal-pages-review-fixes`, `personal-pages-five-shops`).

What the tests check:

- Review round (AI #1, 8 points): Sales and other income label; `noLastYear` when last year is zero (no `() %`); guest has the same quick buttons and truthful note; Needs you holds only late or due-within-7-days documents (a bill due in a month is left out); late documents group as `N bills are late, $X` / `N invoices are late, $X` with Open unpaid bills / Open late invoices and report `lateCents`, while one is named as before; Show All books once; Refresh button; month-end in words (`Since November 2026 ended.`); empty book starts with Record your first sale / Bring in your data; signed-in reads reports once, loads no entries/invoices/bills collections, and rates come only from the shown `profit-and-loss` period.
- Figures equal the official report in USD, JPY and KWD: income, costs, profit and earlier-year comparison equal `profit-and-loss` metadata; unpaid bills equal `open-bills` metadata; both overdue Oakview bills are counted ($1,480 due 20 May 2025 and $700 due 8 Oct 2025 = $2,180, two late bills, grouped into one line).
- Complex guest book: Euro entries converted at the entry rate agree with the official report; split entries and part payments agree with `profit-and-loss`, `open-bills` and `open-invoices`; part-paid Dune invoice shows $900 left and part-paid supplier bill shows $700 left; open-document rows sum to the report totals.
- Two currencies: `Rates used: 1 EUR = 1.10 USD` is shown from the shown period report only (the earlier period rate is not shown).
- Request count: opening signed in makes six official report requests and one who-did-what request; `projects` is asked for the Open projects button; loading collections adds none; Refresh makes the same seven again. `useDataNeedsStore.asked` has no `transactions`, `invoices` or `bills`.
- Review round 2: a guest presses both buttons (Open late invoices and Open unpaid bills) and lands on the normal sales and purchases tabs with the due-date oldest-first late-only request, no technical report name and no signed-in warning; the lists then show only late open documents, oldest due date first, with a "Showing late invoices only" / "Showing late bills only" line and Show all. Paid, draft and void documents are left out; a part payment stays. Show all restores the full list and removes the line; opening the page from the menu clears it. In the sample company the late-only lists have the first-page counts: 16 invoices and 8 bills. An empty book says "Your books are empty" once with its line and two buttons and leaves out "How you stand".
- Deleted label: when a picked label disappears from the books, the page says "That label is no longer in these books. Showing all books." and reloads all books; no empty filter is left behind.
- Person with fewer rights: a viewer sees no Undo button; opening records stays allowed; a refused report says "Not allowed for you" and "Your role cannot see these figures."
- Guest: the sample books open with no server requests; the page says what a guest cannot do ("Not possible here", sample books keep no history of who did what).
- AI off: open, filter change and Try again request only `/api/v1/reports/registry/...` and `/who-did-what`; zero AI/assistant/credit requests.
- Needs you shows at most five, most urgent first, then "Show all" / "Show fewer"; the first need is not repeated in Needs you; when nothing waits the calm line appears once and no empty Needs list is rendered.
- The feedback mark dispatches `ledgerflow:feedback`; Back returns to My pages.
- Empty book: "Your books are empty" appears once (not repeated in How you stand), with Record your first sale and Bring in your data; How you stand is left out until there are books.

## Browser screenshots

All in `docs/verification/images/first-page/`. These pictures are from the first build before the 28 December review wording changes (for example they still show "Money in" and a single named Oakview bill); updated browser pictures were not taken in this round. They show the real first page in the running app as a guest with the made-up sample books (five shops unless named complex), light and dark, English and Hebrew, computer (1280 px wide) and phone (390 px wide).

- `five-shops-en-1280-light.png`: Do this first with Oakview bill BILL-2025-001 ($1,480, 587 days late), Needs you with BILL-2025-002 ($700) and month-end steps, four figures, quick actions, guest "What was done".
- `five-shops-en-1280-dark.png`: the same page in dark mode.
- `five-shops-he-1280-light.png` and `five-shops-he-1280-dark.png`: the same page in Hebrew, right to left.
- `five-shops-en-390-light.png`, `five-shops-en-390-dark.png`, `five-shops-he-390-light.png`, `five-shops-he-390-dark.png`: the phone layout, including the stacked Do this first card and main button.
- `keyboard-en-1280-light.png`: keyboard-only focus on the one main "Open bill" button (7 Tab presses from the page controls; visible focus ring).
- `complex-en-1280-light.png`: complex guest book (5,210 entries) with two currencies, showing `Rates used: 1 EUR = 1.10 USD`, late bills and late client invoices.

## Timings with 5,000 entries

Measured in the running app in the cloud browser on the complex guest sample book (5,210 entries, USD with EUR entries), English, light, 1280 px wide. Each value is wallpaper-clock time in the browser (ms):

- Open: click "Open the first page" until Do this first and figures are rendered — runs 1667, 1500, 1651; median **1651 ms**.
- Filter change: choose "North Region" in Show until Do this first and figures update — runs 717, 654, 673; median **673 ms**.
- Requests to `/api/` during these runs: **0** (guest books are local).

These are guest-browser timings on the in-browser sample book, not signed-in server/database timings.

## What does not work yet

- Signed-in browser screenshots were not taken here: the preview VM has no live database to sign in to. The signed-in first page is covered by the screen tests with stubbed official-report and who-did-what answers.
- The 5,000-entry timings above are for guest sample books in the browser; a signed-in workspace adds server and database time.
- "What was done" shows the latest five rows from `who-did-what`; "Open Who did what" shows the rest. Undo appears only where that command offers an undo and the role is bookkeeper or higher.
- The split question and rate-check controls are left out until they exist. No button does nothing.
- This remains a trial page under Reports → My pages; nobody's opening page changes until the owner says so.
