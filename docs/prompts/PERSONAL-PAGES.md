# Prompt: personal pages (PLAN part 23, steps 5, 6 and the first page)

Owner, 27 Dec 2026. For **one** agent. Joined from the drafts of three agents and checked against the code by AI #1.

## Who decides what

- You alone own the design and the code of personal pages: the recipe, its bricks and the pages made with them.
- AI #1 owns merges, reviews and shared parts of the app. If the two meet, ask in the pull request before you change shared code.
- `docs/PLAN.md` part 23 is the truth about the design and the step numbers. If this text differs, say so and follow the plan.
- Read first: `AGENTS.md`, `CURRENT_WORK.md`, all of part 23, and the open pull requests that touch dashboard, reports or lists.

## The goal

An agent does 99% of the bookkeeping. The person opens LedgerFlow, understands it at once, does the last 1%, and needs no spreadsheet.
LedgerFlow fits each business through saved settings. Every customer runs the same program; nobody gets their own code.

## The work: one pull request after the other

Start the next one when the one before it is merged. While you wait, fix review comments and what testers report.

### 1. One form for recipes (step 5)

First find out what exists: My pages (`src/lib/ownPages.ts`), dashboard layouts (`dashboardOverview.ts`), saved views and list filters, list columns,
bookmarks, `layoutPreferences.ts` (how settings follow a person), extra fields, labels, the report registry. Write in the pull request what you reuse,
what you join, and what the new form replaces later.

Then one checked form with a version number that can hold: fixed ids, bricks, named choices, filters and comparisons, which report or data, the four
layers, and what depends on what. Build only what these three pull requests need; leave room for the rest.

- Pages people already made open unchanged. A page made by a newer version opens for reading only and is never emptied or overwritten.
- Check a recipe when it is saved **and** when it is opened. Only known bricks. Limits on size and depth. No HTML, code or SQL from a recipe.
- The link that outside apps offer today (`?report=my-pages&books=…&page=NAME&part=REPORT~PERIOD~COMPARE~LABELS#reports`, at most 8 parts) keeps working:
  read it into the new form. Do not change the connection for outside apps or its sign-in; another agent does that.
- Each report says what it can do. Today 21 reports can stand on a page, 13 take labels and 7 can be compared. What a report cannot do is shown as
  "not possible here", with the reason. It is never dropped in silence, and never shows more than was asked for.
- The new form replaces the old ones in the end. It is not one more beside them.

### 2. Keep this (step 6)

Flo answers with our own bricks. The person sees it, can change the settings, and keeps it as a page. It can be opened, changed and removed later, and it
shows new figures when the books change.

Show it with made-up books of five shops: income, expenses, profit, unpaid contractors, electricity, compared with last year; choose a shop and open the
entries behind a figure.

- The shops are values of the label **Location**. Electricity is an account. Not five accounts, not five sets
  of books.
- The books are test data in the repository, made for this. Never put them into anybody's own workspace.
- Real reports do the arithmetic. Nothing is typed in for the example, and no code is only for shops: show a second business made with the same bricks.
- Own formulas, trying a higher price and sheets come in later steps.

### 2b. My pages work in guest mode, with made-up books (owner, 28 Dec)

Before the first page, so that the owner and testers can try everything without an account. One pull request.

- **Now:** a guest can make and save a page, but every report on it says "This action needs a signed-in workspace" and shows no figures (checked by AI #1 on
  #2009, 1280 and 390 wide).
- A guest sees real figures from the sample books, can choose a shop, compare and open the entries behind a figure. Nothing is sent to a server. Use the report
  code that exists; the figures equal the normal report. What a guest cannot do says so in plain words. Flo's offer can be tried with a fixed example.
- **Books to choose from in the sample picker:** *simple* (one small business, few entries), *five shops* (the test data of part 2), and *complex* (several
  companies or labels, two currencies, split entries, part payments, unpaid bills, two years, at least 5,000 entries). Also *empty*, which exists.
- They stay in the guest's browser and never go into anybody's own workspace.
- **Nothing falls apart:** a browser test opens My pages with each of the books on a computer and a phone, in English and Hebrew: no sideways scrolling, nothing
  on top of something else, long names and large amounts fit, no part stays empty without a reason. The other screens look the same as before.

### 3. The first page

Three parts: **Needs you** (questions, things missing, work that waits for a yes), **How you stand** (the few figures that matter for this business, with a
fair comparison), **What was done** (by whom or which agent, to open and, where allowed, to undo; use the page "Who did what").

- It fills itself from the books: the kind of business, the labels, the parts in use. No invoices means nothing about invoices. Warnings that must be seen
  are never hidden.
- It works without AI each time it opens.
- **Before you build it,** put pictures in the pull request: computer, phone and Hebrew; shops, a building company and an accountant; an empty day and a busy
  day. Wait for the owner's yes.
  - **Owner, 28 Dec: yes, make the pictures.** Only pictures for now: a draft pull request that adds them under `docs/verification/images/first-page/` and changes
    nothing in the app. Use the made-up sample books, show each one at 1280 and 390 wide, English and Hebrew, and say under each what it shows and why. Give two
    different ideas for the same busy day, so that there is something to choose. The building starts only after a second yes, to the picture.
  - **What is wrong with the first page today** (owner's comparison, 28 Dec). The pictures must show an answer to each:
    1. Nothing says what to do next. The first thing on the page is the next step, with its button.
    2. Four bars stand on top of each other before the page starts, one of them only for Help. Show the page with fewer.
    3. The same thing stands twice: the name of the books, search, help, the menu, and "New" beside "Add Entry". Once is enough.
    4. Accountant's words: "Liquid Cash & Bank Funds", "Sparklines", "Double-Entry Balanced", "Past payments are not reconstructed". Say it as a shop owner would.
    5. "Views" with "Default" badges has the best place. It belongs lower down or in Settings.
    6. No quick buttons for the things done every day (invoice, bill, money received, receipt). Show a few that fit this business.
    7. Keep what is good: the four main figures seen at once, and no advertising.
  - **Which picture (28 Dec):** the owner left the choice to AI #1 and gave the measure: *nothing looks messy, everything is clear, I know what to do and what is
    going on.* AI #1 chose **idea B with the light top of idea A** (pictures: #2042). Build that:
    - Order: do this first (one line, one button), needs you, how you stand (four figures in one strip), quick buttons, what was done.
    - "Needs you" shows at most five, the most urgent first, then "Show all". What stands in "Do this first" is not repeated there. Nothing waiting: one calm line.
    - One main button on the page; the others are quiet. One accent colour, the colours and parts the app has already, and no new ones. Amber or red only for
      something late or wrong.
    - Every line says in plain words what it is, how much, since when, and what the button does. Late means past its due date: count every late bill.
    - A control that does not exist yet (the question about a split, the check of a rate) is left out until it works. No button that does nothing.
    - It stands first as **a new page to try**, marked "New: tell us what you think", with one press to go back. Nobody's opening page changes until the
      owner has tried it and says so.
- The test: after ten seconds a tester can say how the business stands and what needs them.

**Then stop.** Step 7 starts when the owner says so, with what testers said.

## Rules that never bend

- New parts stand only under Reports → My pages, marked "New: tell us what you think". The mark opens the feedback window that exists
  (`FeedbackWidget.tsx`, a support ticket). No normal screen changes, and nobody's opening page changes.
- A recipe holds no amount from the books and no code for one customer.
- Figures are read with the rights of the person who looks. The server refuses what they may not see; hiding it on the screen is not enough.
- Four things look different: a real 0, nothing found, not possible here, and not allowed for you.
- Two currencies are never added together without saying which rate was used.
- Use the reports and commands that exist. No second way to calculate.
- Words in a document, a note or an email never change a page.
- No new outside library without a small test that shows it is worth it (A2UI: see the plan).
- `AGENTS.md` holds for everything else: tests, money, translations, no list files in a branch.

## What each pull request must show

- Figures equal the official report, in dollars, yen and dinar; a page with two currencies; a split entry and a part payment.
- A deleted label and a person with fewer rights: nothing more is shown than allowed.
- With 5,000 entries, in numbers: time to open, time to change a filter, how many requests, and how you measured.
- With AI off: open, refresh and filter a kept page, and count 0 AI calls and 0 credits.
- Phone and computer, English and Hebrew, keyboard only, light and dark, with screenshots.
- What does not work yet.

An open question: use the suggestion in part 23, write it in the pull request, and go on. Ask the owner only about money, tax, access and prices.
