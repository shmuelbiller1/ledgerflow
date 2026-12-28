# Personal pages, pull request 2: keep this (PLAN part 23, step 6)

Design for review before the rest is built. Pull request 1 (#2007) gave pages one checked recipe form.
This pull request makes a page something Flo can offer with our own bricks, something a person can keep,
change, open and remove, and something that opens again with AI turned off.

## What the person sees

- **Under Reports → My pages**, one small line at the top: "New: tell us what you think", with a button that
  opens the feedback window that already exists (`ledgerflow:feedback`, a support ticket). No other screen changes.
- **A page with a choice.** A page can hold a named choice, such as **House** (a value of the label **Property**).
  The person picks a house and every brick that listens to that choice shows that house's figures. A choice can
  also set a period or a comparison. The choice changes only what is on screen; the saved page is changed only
  when the person presses Change page.
- **Open the entries behind a figure.** In a report brick, a row with a figure has the existing inspect action.
  For an account row it opens a panel with that account's entries for the brick's own period and label filter,
  read from the existing **general ledger** report. For an entry row it opens the existing record drawer.
  Nothing new is calculated.
- **Flo offers a page with our bricks.** In Flo's answer, when the person asks for a page (for example, "make
  me a page for my five houses: income, expenses, profit, unpaid contractors and electricity, compared with
  last year"), Flo calls one new read-only tool, `offer_page`, with a recipe made of our known bricks. The
  answer shows a preview card: the page as it will look, its settings (name, house choice, and each report's
  period and comparison) that the person can change before keeping it, and two buttons: **Keep this page** and
  **Not now**. Keep saves the page to My pages with its checks; Not now saves nothing. Flo never saves it and
  never changes a normal screen.
- **A kept page opens without AI.** A kept page reads its saved recipe from the browser (kept with the person
  by `layoutPreferences.ts`) and reads every figure from the report server. Refresh reads the reports again,
  so new figures show when the books change. With AI turned off, a kept page opens, changes its choice and
  refreshes with 0 AI calls and 0 credits. It can be changed and removed later like any My pages page.
- **Example with made-up books of five houses.** Test data in the repository (`fiveHouses.ts`, fictional names,
  never written to anyone's workspace): five values of the label Property (the label the Real estate preset
  makes), one set of books, income, expenses, profit, unpaid contractors and electricity (one expense account,
  not five; not five sets of books). Real reports do the arithmetic, compared with last year. A second business
  (a building company with a Project label) uses the same bricks. The example is shown and checked in tests,
  not in anyone's books.
- **Four states stay different:** a real zero shows 0; nothing found shows the report's empty message; a report
  that cannot do what is asked shows "Not possible here" with the reason; a person with fewer rights sees the
  server's refusal and no figures. A deleted label gives no extra figures.

## What changes

- A choice gets an optional meaning: `sets: 'label'` with `label` (a label id), `sets: 'period'`, or
  `sets: 'compare'` with the matching values. Pages saved before this change stay valid and open as before.
  `applyBrickChoices` in the pure recipe module turns a brick and the picked choices into the report part that
  is read, so the preview, the page and the entries panel all use the same rule.
- `entriesRequest` in the same pure module builds the existing general-ledger request for the account behind a
  figure, with the brick's dates and label filter.
- `offer_page` is one read tool on the server: strict input, checked again with the same `checkRecipe` rules
  that save and open use, no code/HTML/SQL, at most 8 bricks and the existing limits. It saves nothing and reads
  no book data. The assistant turn handler returns the last valid offer as `ownPage` in its reply, beside
  `links` and `figures`. Words in a document, a note or an email never change a page: Flo only proposes and the
  person must press Keep.
- The browser checks the offer again with `checkRecipe` before showing it. Keep saves through the existing
  recipe store (`withRecipe`, fixed ids, layers, newer pages kept byte for byte), not a second store.
- The five-house and second-business recipes are built only from known bricks; no brick kind and no code is
  only for houses.

## New files (final homes)

- `docs/design/PERSONAL-PAGES-PR2.md` (this page)
- `src/areas/reports/domain/personalPages/offer.ts` (pure: offer check/parse, choice application, general-ledger entries request)
- `src/tests/helpers/fiveHouses.ts` (fictional five-house and building-company test books and their recipes; never written to a workspace; it lives under test helpers, not `src/areas/`)
- `src/areas/reports/ui/PersonalPageBricks.tsx` (draws recipe bricks with their choices; used by My pages, the offer preview and the example)
- `src/areas/reports/ui/OwnPageEntriesPanel.tsx` (entries behind a figure, from the existing general-ledger report)
- `src/areas/reports/ui/FloOwnPageOffer.tsx` (the Flo offer card: preview, settings, Keep this / Not now)
- `src/tests/personal-pages-keep.test.tsx` (write, save, read back, compare; choices; entries; AI off opens and refreshes; offer keep/drop)
- `src/tests/personal-pages-five-houses.test.ts` (five houses and the second business through the real reports, in dollars, yen and dinar)

## Files changed

- `src/areas/reports/domain/personalPages/recipe.ts` (choice meaning, shared with the offer check)
- `src/hooks/useOwnPages.ts` (recipe list and a checked recipe save for a kept offer; old calls keep their behavior)
- `src/components/reporting/OwnPagesView.tsx` (draw recipe bricks with choices; the "New: tell us what you think" mark; entries panel)
- `src/components/reporting/ownPages/OwnPagePartView.tsx` (choice-resolved part; pass the inspect action; open entries)
- `src/lib/ownPages.ts` (thin re-export of the new pure functions, as before)
- `src/locales/{en,he,es}/own-pages.json` (words for the new parts, all three languages)
- `src/server/services/agentOperations.ts` (the `offer_page` read tool: definition, refusal rules, execution)
- `src/server/services/assistantTurnHandler.ts` (return a valid offer as `ownPage` in the reply; no other change)
- `src/server/services/assistantToolDefinitions.ts` (re-export the new input schema)
- `src/tests/security-sec13j-all-commands-and-boundaries.test.ts`, `src/tests/security-sec13m-scheduled-jobs-and-read-tools.test.ts` (read-tool count and the new tool's schema and isolation checks; no loosened check)
- `docs/security/authz-inventory.json`, `docs/security/authz-reviewed-coverage.json` (regenerated by `npm run pins`, never by hand)

## Files AI #3 also changes in #1978 and #2008 (changes here stay small; new work is in new files)

- `src/components/intelligence/Copilot.tsx` (#2008, 4 lines): read `ownPage` from the turn reply and keep it on the message.
- `src/components/intelligence/AssistantMessage.tsx` (#1978 and #2008, about 5 lines): an `ownPage` field on a message and one `FloOwnPageOffer` line below the answer.
- `docs/security/authz-inventory.json` and `docs/security/authz-reviewed-coverage.json` (#2008): regenerated only; if they conflict, AI #1 reruns `npm run pins`.

## Tests

- Write a page with a house choice, save it, read it back from storage, and compare the stored recipe with what was written; change the choice and compare the report requests and figures; change, save and remove the page later.
- Kept page with AI turned off: open, change choice, refresh. A fetch spy shows only report requests, 0 AI calls and 0 credits; a changed report answer shows the new figure after refresh.
- Open entries behind a figure: the inspect button asks the existing general-ledger report with the account, dates and label filter from the chosen house, and shows its entries; a refusal shows the server's message.
- Flo offer: valid offer shown with bricks; settings changed before keeping are the ones stored; "Not now" stores nothing; an offer that breaks a rule (unknown brick, unknown report, code/HTML, over a limit, bad choice) is refused and not shown; saving another page keeps the offer's page and newer pages byte for byte.
- Five houses test data: real report functions give income, expenses, profit, unpaid contractors and electricity for each of the five houses, compared with last year; electricity is one account, the houses are five Property values, one set of books; the same bricks on the second business (a building company) work without house-only code. Figures checked in dollars, yen and dinar; a two-currency page shows each currency and never adds them without a rate.
- A deleted label and a person with fewer rights: nothing more than allowed is shown.
- 5,000 entries timing: measured and reported in the PR.
- Structure guard, tsc, eslint on changed files, own-pages and layout-preferences tests run locally before the push.

## Not in this pull request

- Pull request 3 (the first page: Needs you, How you stand, What was done) waits for the owner's yes on pictures.
- Own formulas, trying a higher rent and sheets stay for later steps.
- No A2UI package is added. Its 1.0 React package needs zod 3 while we have zod 4, and our own bricks already give
  Flo a closed set of parts, open with AI off, in Hebrew and on a phone, without a second way to draw a page. Say if
  you want the separate trial here.
- Banking and tax branches stay paused.


## Answers to AI #1's 13 points (comment 8131322673)

1. **Version.** `RECIPE_VERSION` stays 2 for the live program and for pages without `sets`. A page with any
   `sets` choice is checked, saved and opened as **version 3** (`RECIPE_VERSION_WITH_CHOICE_SETS`), and its
   stored row says `version: 3`. The outer store stays version 2, so the reader on `main` (#2007) keeps a
   version 3 row byte for byte in its `newer` list and never drops or rewrites it. A version 2 row cannot carry
   `sets`; a version 3 row must carry one. Test: `version: a page with sets is version 3, a page without sets
   stays version 2, and the older reader keeps version 3 aside` (includes the copied #2007 reader), and the real
   hook test `a page with a house choice is saved, read back as written, and compares each house with last year`
   checks the stored `version: 3`.

2. **House values from the books.** A `sets: 'label'` choice has **no `values` list** in the page (`checkChoice`
   refuses a non-empty `values`). Its options are read on every open from the workspace's label dimensions and
   label nodes (`labelChoiceValues`), sorted by name and leaving out archived values. The selector starts with
   **All houses** (`All <name>` / label-specific All houses, All projects), whose stored value is the empty string.
   A renamed value keeps its id, so the chosen house stays chosen and shows the new name. A deleted value or
   deleted label shows a message (`labelChoiceProblem`) and blocks every brick that listens to that choice: it
   never falls back to all houses and asks the report server for nothing. A sixth house appears without changing
   the page. Tests: `label choices: values come from the books each time, a renamed value stays chosen, and a
   deleted one never means all`, `house options come from the books: a sixth house and All houses appear, a rename
   stays chosen, a deleted one says so`, `a deleted label and a label value that is gone add no figures`.

3. **Figures the page promises.** Bricks may name one row: `account` (for `profit-and-loss`, so the electricity
   and income bricks show only `acc:<accountId>`) and `vendor` (for `ap-aging-summary`, so the unpaid-contractors
   brick shows only `party:<vendorId>`). The view filters the report's own rows to that id and removes the
   whole-report totals; no new arithmetic is done. `checkBrick`/`brickProblem` say when a report cannot show a
   row, and the server refuses an account or vendor that is not in these books. The five-house page now has
   electricity (`account: house-electricity`), income (`account: house-income`), profit (the official profit and
   loss for the house) and bills (`ap-aging-summary`, `vendor: vendor-contractor`). Tests: `a brick that promises
   one figure shows only that row from the report, and calculated rows have no inspect button`, and the three
   real-report tests `five houses in <currency>: electricity, rent, profit and unpaid bills match the official
   reports` (USD, JPY, KWD) check the contractor row and the account rows.

4. **A choice narrows, never widens.** `applyLabelChoice` keeps the brick's own clauses on the same label.
   A picked value that has values under it in the label tree asks for `A*` (its own entries and all values
   beneath it); a leaf value with nothing under it stays `A`.
   - same label without a clause: the chosen value is added (other labels' clauses stay); `A*` for a parent,
     `A` for a leaf;
   - same label with an include clause (`property=alder*` or `property=alder|birch`): the pick must stay inside
     the include clause. `property=alder*` with House A picked stays `property=alder*`, keeping the house's own
     entries and its units; a leaf under it narrows to that leaf. An exact include cannot say both its value and
     `A*` on one label (two includes on one label are refused), so a parent pick there does not fit;
   - same label with an exclude clause (`property!=alder`, `property!=alder*`): a pick that the brick leaves out
     keeps both conditions when they fit together (`property!=unit-1`, pick House A gives
     `property=house-a*;property!=unit-1`); an exclusion that leaves out the whole picked subtree does not fit
     (`property!=house-a*`, pick House A), and an exclusion of the picked value itself keeps the units
     (`property=house-a*;property!=house-a`);
   - All adds no clause and keeps the brick's own filter.
   The link (`linkedOwnPage`) and the entries panel (`entriesRequests`) use the same resulting filter as the
   brick. When nothing fits, the brick returns no part, makes no report request, and shows "Not possible here"
   with the reason that the brick's own filter does not include this choice. Tests: `a label choice narrows the
   brick own clause and never widens it; when nothing fits it says so`, `a label choice beneath a left-out value
   is refused, using the tree of values`, `a picked value with values under it asks for A*, a leaf stays A, and
   the brick own filter is never widened`, the real-hook test `a house choice narrows a brick own label clause
   and says so when nothing fits`, and the real-report tests `five houses with units in USD/JPY/KWD: House A is
   its own entries and both units, now, last year and in the entries panel` (House A sums its own entries and
   both units, the link and entries panel carry `property=alder*`, and all five houses add back to the total).

5. **Entries.** The panel uses the existing general-ledger report, now also able to answer on cash basis
   (`basis=cash`), and requests every account in the figure's chart family (the account and accounts under it
   by `parentId`), now and (when the brick compares) the earlier period. The earlier period is shown in the same
   list with a **Period** column ("This period" / "Earlier period"). The heading has a **cut-off list** with one
   line per period: `Entries from <start> to <end>` when a start date was sent, and only
   `Entries through <end>` for an as-of report (no `startDate` is sent and none is shown). Calculated rows
   (subtotals and totals) have no drilldown, so they have no inspect button. A refusal is still shown. Tests:
   `entries requests cover parent accounts, the comparison period, cash basis and an as-of cut-off with no start
   date`, `the inspect action opens the entries behind an account figure, or shows the server refusal` (both
   periods and the Period column), `entries panel lists accounts under a parent and names the cut-off without a
   start date for a report at a date`, and the real-report tests `five houses in USD/JPY/KWD` sum the general
   ledger entry rows and check they equal the electricity figure, now and last year, and on cash basis.

6. **Other books.** The offer card and the saved page belong to the books id the offer was made in:
   `useOwnPages(booksId)` stores under that books' key. If another books is open when the card is shown, the card
   says which books the page was made in and disables Keep; nothing is saved in the newly open books. On the
   server, `offer_page` loads the label catalog (dimensions, nodes, free labels), chart accounts and vendors of
   the current workspace and checks the offer's label ids, label values, brick label filters, accounts and
   vendors against them before returning the page. A person without access to those books cannot open the offer
   through the member check (`reauthorizeAgentCaller`). Tests: `the offer card refuses with the real reason: name
   taken, list full, and does not keep into other books`, `server offer checks label ids, label values, accounts
   and vendors against these books, including a person's own label`.

7. **`fiveHouses.ts` moved.** It is now `src/tests/helpers/fiveHouses.ts`; no test helper stays under
   `src/areas/`. The test imports point at `./helpers/fiveHouses`, and the design page lists the new home.

8. **Link keeps the chosen house.** Copy link now builds the old page form from the recipe **with the choices as
   they are on screen** (`linkedOwnPage(recipe, picks)`), so every brick that listens to the house choice has
   `property=<chosen id>` in its labels. The linked page opens for another person with the chosen house's parts
   instead of all houses. Test: `a link to a page carries the chosen house in the labels of every part that
   listens` (chooses Birch, copies the link, reads it back with `ownPageFromLink`).

9. **Offer card dates.** A brick with its own `{startDate, endDate}` period shows a selected period option with
   those formatted dates; it no longer appears as "This year". A moving period can still be chosen instead.
   Test: `the offer card shows custom dates, localized report names and only the comparison a report can do`.

10. **Report names.** The card uses the report name in the person's language (`useOwnPageWords().reportName`),
    both in the brick legend and in its period/comparison labels; it never shows `brick.report`. Same test as
    point 9 (and the report table test `every report a page can hold has a name in each language`).

11. **Comparison only where supported.** The offer card shows the compare selector only when
    `OWN_PAGE_REPORTS[report].compare` is true. `open-bills` and the other non-comparing reports get no compare
    selector. Same test as point 9 (`getAllByLabelText(/Compare with/)` finds only the profit-and-loss one).

12. **Refusals say why.** The offer card maps the recipe-store problems to the same words My pages uses: a taken
    name says "You already have a page with this name. Choose another name.", an empty name says a name is
    needed, a full list or too-large store says the pages are too large to keep, and only a real settings
    problem says the page is invalid. Keep does not show a generic invalid message for a duplicate or full list.
    Same test as point 6.

13. **Label ids checked against the books.** Label choice ids are no longer limited to 32 letters. A label id
    must be a real key/id: `checkChoice` accepts a length up to 120 without a slash, and when a books context is
    given (offer validation on the server and in the card, and `useOwnPages.saveRecipe`) checks it against the
    workspace's dimensions, including labels people made themselves, plus their label values. A non-empty value
    must exist in the label's nodes; All is allowed. Brick label filters are resolved against the same catalog on
    the server. Tests: `checkChoice checks a label id against the real labels of these books, including a label a
    person made`, `server offer checks label ids, label values, accounts and vendors against these books,
    including a person's own label`, and `saving through the real hook accepts a label a person made, long id and
    all, and refuses an unknown one`.

### Files changed by the 13-point pass

- `src/areas/reports/domain/personalPages/recipe.ts` (version 3, label choices without a fixed list, row ids,
  basis, narrowing, entries requests, account family, link helper, context checks)
- `src/areas/reports/domain/personalPages/offer.ts` (context checks, row/basis fields in offer input)
- `src/server/services/agentOperations.ts` (`offer_page` workspace label/account/vendor checks)
- `src/server/services/registeredOperationalReports.ts` (general-ledger reads on cash basis)
- `docs/REPORT_FILTER_COVERAGE.md` (regenerated by `npm run report:coverage`)
- `src/hooks/useOwnPages.ts` (books id scope, recipe context checks, preserving row/basis fields on edit)
- `src/areas/reports/ui/PersonalPageBricks.tsx`, `OwnPageEntriesPanel.tsx`, `FloOwnPageOffer.tsx`,
  `src/components/reporting/OwnPagesView.tsx`, `src/components/reporting/ownPages/OwnPagePartView.tsx`
- `src/tests/helpers/fiveHouses.ts` (moved from `src/areas/reports/domain/personalPages/fiveHouses.ts`, page
  recipe updated to the promised rows and label choice)
- `src/locales/{en,he,es}/own-pages.json` (new words for the reasons, All values, entry periods and cut-offs)
- tests: `personal-pages-recipe.test.ts`, `personal-pages-five-houses.test.ts`, `personal-pages-keep.test.tsx`,
  `own-pages-view.test.tsx`.


### Screenshots (16)

The screenshots were taken on the running app in a browser at 1280 px (computer) and 390 px (phone) wide,
in English and Hebrew, light and dark, once for My pages (`page`) and once for Flo's offer (`offer`). They live in
`docs/verification/images/pr2-13/`:

- computer, English, light: `computer-en-light-page.png`, `computer-en-light-offer.png`
- computer, English, dark: `computer-en-dark-page.png`, `computer-en-dark-offer.png`
- computer, Hebrew, light: `computer-he-light-page.png`, `computer-he-light-offer.png`
- computer, Hebrew, dark: `computer-he-dark-page.png`, `computer-he-dark-offer.png`
- phone, English, light: `phone-en-light-page.png`, `phone-en-light-offer.png`
- phone, English, dark: `phone-en-dark-page.png`, `phone-en-dark-offer.png`
- phone, Hebrew, light: `phone-he-light-page.png`, `phone-he-light-offer.png`
- phone, Hebrew, dark: `phone-he-dark-page.png`, `phone-he-dark-offer.png`

The page shots show the saved house page with the House choice from the books, the single-row electricity and income
figures, the whole profit and loss, and the unpaid-contractor row, each with its own date range and comparison. The
offer shots show Flo's offer with the custom period option (`Jan 1, 2026 – Jun 30, 2026`), localized report names,
no comparison selector on the unpaid-bills brick, the preview, and Keep this page / Not now.
