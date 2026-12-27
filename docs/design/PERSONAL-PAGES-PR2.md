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
- `src/areas/reports/domain/personalPages/fiveHouses.ts` (fictional five-house and building-company test books and their recipes; never written to a workspace)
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
