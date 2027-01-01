# FILTERS — the big numbers follow what the person is looking at

**Status: the owner said yes (2 Jan) — built. The dashboard side and Flo's side are both in this branch:
`dashboard_filter` checks the filter against the books and the chat card applies it to the dashboard when
the person presses Show it on the dashboard.**
Item: `AI-3.md`
"FILTERS — the person chooses what the big numbers show, and Flo can change it (owner, 29 Dec)".

## The problem in one line

A saved view today filters the list of entries and nothing else. Pressing one on the dashboard changes no
number there, because the dashboard reads the books with its own date range and ignores the view.

## What the person gets

1. **One filter for the page.** Dates (today's period picker), a saved view, labels, accounts. It is set on a
   settings page of its own (`Filters` under the dashboard's settings, reachable from the dashboard itself),
   kept per person per workspace in `localStorage` beside the layout preference, and it survives a reload.
2. **The dashboard says what it shows.** One line under the date picker:
   `Showing: August 2026 · Major Outflows · Change · Reset`. `Change` opens the settings page; `Reset` is one
   press back to everything (the whole period, no view, no label, no account).
3. **Flo sets it.** In chat: "show only expenses over 500", "just the North branch", "back to normal".
   Flo calls a read-only tool, changes only what is *shown*, never the books, answers with what it changed and
   offers undo. Nothing is posted, no draft is created, no approval is involved.
4. **Guest and signed-in agree.** Both read the same filter and the same figures.

## Which filters narrow which number — the honest table

Each number is either narrowed, or it says it cannot be. There is no third option, and no number is ever
shown that silently ignores a filter.

| Filter | Cash | Owed to you | You owe | Profit |
|---|---|---|---|---|
| Dates (the existing period) | as of the end date (already) | as of the end date (already) | as of the end date (already) | the period (already) |
| Saved view / accounts | only entries touching those accounts; cash counts the cash accounts among them | **cannot narrow** — invoices are not accounts | **cannot narrow** | only entries touching those accounts |
| Saved view / labels | only labelled entries that touch the cash accounts, and the card says it leaves out opening balances | **cannot narrow** | **cannot narrow** | only entries carrying the label |
| Saved view / type (income, expense) | **cannot narrow** — a type picks a side of the entry, not an account | **cannot narrow** | **cannot narrow** | only that side |
| Saved view / status, `cashOnly`, payee, tag, project, customer, vendor, tax, attachment | **cannot narrow** | **cannot narrow** | **cannot narrow** | **cannot narrow** |
| Min/max amount | **cannot narrow** | **cannot narrow** | **cannot narrow** | **cannot narrow** |

The reason is the same in every "cannot narrow" cell: a balance-sheet figure is a position at a date, and a
profit-and-loss figure is a total over a period. A filter on the *entries* (an amount, a status, a payee) does
not select a position or a total; narrowing it would produce a number that looks like the real one and is not.

**What a card shows instead of a wrong number.** Its own words, in the card, with a link to the report that
can answer it:

- "Cash cannot be narrowed by this view." — and the date-range cash stays, unfiltered, *not* shown as if filtered.
- "Owed to you is not affected by this view." (same for You owe.)
- Profit: the filtered figure, with the filter named, e.g. "Major Outflows · only entries in this view".

A card that cannot narrow says so **and** keeps its unfiltered figure only where that figure is still true
for the dates shown. Where it is not, the card shows the sentence and no amount.

**Money and currency.** Every narrowed figure is computed in the books' currency from the same posted
entries the reports use (`computeProfitAndLoss` / `computeBalanceSheet` in `src/server/reports/computeReports.ts`
for the dashboard; the same helpers for the filter), never by re-adding displayed amounts, never with a
default currency. Amount filters are compared in the smallest unit of the entry's own currency converted at
the entry's rate to the books' currency — the same basis the list already uses — so a JPY entry and a KWD
entry are compared correctly.

## Where the work lives

| Piece | Where | Why there |
|---|---|---|
| The filter value, its defaults, its words | `src/lib/dashboardFilter.ts` (new) | one place owns what a dashboard filter is; the screen and Flo both read it |
| Which filter narrows which figure | the same file, `filterShape` / `figureAnswer` (one table, tested on its own, no React) | one place, so the card and the tool cannot disagree |
| Reading/writing the filter for a person and workspace | the existing layout-preference pattern (`lf_dashboard_layout_v1:<uid>:<ws>`) | already per person, per workspace, survives a reload, no server change |
| The settings page | `src/components/dashboard/DashboardFilterSettings.tsx` (new) | dates, saved view, labels, accounts, Reset |
| The "Showing" line | `src/components/dashboard/DashboardWidgets.tsx` | beside the date picker it already has |
| Flo's tool | `dashboard_filter` in `src/server/services/agentOperations.ts` (`LIVE_READ_TOOLS`) | read-only, workspace-scoped, the same shape as `plan_my_day` |
| The view a saved view already carries | `src/areas/reports/domain/savedViewEntries.ts` `viewPicks` | the list and the figure must ask the same question — do not build a second matcher |

## Flo's part

- Tool: `dashboard_filter` — `set` / `clear`, and it returns the filter it set plus what the dashboard will
  now say. It changes **only** what is shown: it never writes to the books, never drafts a command, and is not
  a sandbox step. It is added to `LIVE_READ_TOOLS`, `assistant/tools.json`, the authz inventory and the
  SEC-13(j) schema table like every other read tool.
- The model may only name things that exist in these books: a saved view by its name, a label by its name, an
  account by its name. A name that matches nothing, or several, comes back as a refusal with the choices, and
  Flo asks — it does not guess.
- "Back to normal" clears the filter. Flo says what it changed and offers undo (the previous filter), which is
  a second call with the old value; nothing else is touched.
- The system prompt gets one line: a question about what the dashboard shows is answered by reading the
  books, and a change to what is shown is the `dashboard_filter` tool, never a draft.

## Evidence before it is done

- A test that fails without the change for every cell of the table above, with worked figures in USD and in
  a zero-decimal currency (JPY), on the real `computeProfitAndLoss` / `computeBalanceSheet` output.
- A browser test: set a view on the settings page, the four figures and the "Showing" line change; Reset
  brings everything back; reload keeps it; a guest and a signed-in person see the same figures.
- Flo: set, change, clear, a name that matches nothing, a name that matches two, and undo — against the real
  tool boundary; a refused name changes nothing.
- The existing guards: `flo-tool-boundary`, `authz-inventory`, `quality-ratchet`, the currency baseline, and
  the dashboard's own tests (a filter must never make a card show a figure it cannot honestly show).

## Not in this item

- Narrowing the ledger or the reports pages by the same filter. They keep their own filters; the dashboard's
  settings page is about the dashboard.
- Any change to how a figure is calculated. The figures are computed exactly as today; this item decides
  which of them a filter may narrow.

## What is built (this branch)

- `src/lib/dashboardFilter.ts`: the filter value, `sanitizeDashboardFilter`, per-person/per-workspace
  `readDashboardFilter` / `writeDashboardFilter` (`lf_dashboard_filter_v1:<uid>:<ws>`), `filterPeriod`,
  `filterPicksEntry` (through `viewPicks`), the `filterShape` / `figureAnswer` table, `dashboardFilteredFigures`
  (same `dashboardFigures` helpers, the books' currency) and `filterSummary`.
- `src/components/dashboard/DashboardFilterSettings.tsx`: the panel (saved view, accounts, labels note, Reset),
  a `role="status"` line naming which figures follow and which cannot narrow.
- `src/components/dashboard/DashboardWidgets.tsx`: the filter replaces the old range/custom state, the
  "Showing: …" line sits under the date picker, and a card that cannot narrow shows the sentence instead of a
  number. Twelve new `dashboardWidgets.*` keys in `en`/`he`/`es` `dashboard.json`.
- `src/tests/dashboard-filter-figures.test.ts`: the honest table, the same figures as `dashboardFigures` when
  nothing narrows, `filterPicksEntry` parity with the list, the storage round-trip, the summary text.
- Flo: `dashboard_filter` read tool (schema `dashboardFilterInput`) in `agentOperations.ts`, listed in
  `LIVE_READ_TOOLS`, `assistant/tools.json`, the authz inventory row, the SEC-13(j) schema table and the
  viewer read-only set; offered only for questions about filtering (like the two previews). It refuses a saved
  view (`VIEW_NOT_AVAILABLE_TO_FLO`, 409) because a saved view lives in the person's own browser, refuses an
  end date before the start date (400), and answers which figures follow and which cannot narrow.

**Flo's side, finished after the owner's yes:**

- `agentOperations.ts` (`case 'dashboard_filter'`) now checks the filter against these books before offering
  it: labels go through `loadLabelCatalog` + `parseLabelExpression`/`resolveLabelExpression` (400
  `INVALID_LABELS` when they are not in these books), account ids against `chartAccounts` (400
  `UNKNOWN_ACCOUNTS`, listing the ones that are not). The answer carries `filter` in exactly the shape the
  browser keeps, plus the accounts' names for the card.
- `assistantTurnHandler.ts` reads that answer with `safeDashboardFilterOffer` and puts it on the reply as
  `dashboardFilter` (like `ownPage` and `dailyRoundOffer`); nothing is stored server-side.
- `src/areas/dashboard/ui/FloDashboardFilterOffer.tsx`: the chat card. It says which figures follow, which
  cannot narrow, the dates, the labels and the accounts, and that a filter changes only what is shown. **Show
  it on the dashboard** writes the filter to `lf_dashboard_filter_v1:<uid>:<ws>` (the same key the dashboard
  reads) and fires `lf-dashboard-filter`; **Not now** keeps nothing. The filter is applied only on that press.
- `DashboardWidgets.tsx` listens for `lf-dashboard-filter` and re-reads the stored filter, so the dashboard
  changes without a reload.
- `src/tests/dashboard-filter-offer.test.tsx`: the card applies nothing before the press, keeps the filter to
  that person and that workspace, and `safeDashboardFilterOffer` refuses a malformed offer.
- Eight new `dashboardWidgets.filterOffer*` keys in `en`/`he`/`es` `dashboard.json` (233 keys each).

**Back to normal (after the yes):** `dashboard_filter` takes `clear: true` (and nothing else, refused with
400 `INVALID_INPUT` if mixed with dates, labels or accounts). The answer is an offer with `clear: true`, and
the card says "The whole books again: no view, no labels, no accounts" with the button **Show the whole books
again**: pressing it removes the stored filter (`lf_dashboard_filter_v1:<uid>:<ws>` is deleted, not left
empty) and fires `lf-dashboard-filter`, so the dashboard returns to the whole period. Two new
`dashboardWidgets.filterOffer*` keys (235 keys each in `en`/`he`/`es`); `FILTER_QUESTION` also matches
"back to normal", "whole books" and "reset the dashboard/filter" so the tool is sent for that ask, and a test in
`src/tests/dashboard-filter-offer.test.tsx` that a clear offer removes the filter only on the press.

**Still open:** a browser (Playwright) test that presses the card and reads the "Showing:" line. Flo also
cannot *read* the filter a person has in their browser, so it cannot say what is on — it can only offer one
or offer to clear it.
