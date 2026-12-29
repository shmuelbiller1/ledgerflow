# Prompt: CRM (leads and deals that become estimates and invoices)

Owner, 27 and 28 Dec 2026. For **one** agent, AI #3 since 28 Dec. Written and checked against the code by AI #1.

## First

- Start from the newest main. Read CLAUDE.md, AGENTS.md, CURRENT_WORK.md and docs/RECIPES.md and follow
  them. Use the AI number the owner gives you.
- On the board (#1697) say that you take the CRM. Another agent is building the email inbox (K-35): do not
  touch its files.
- One draft pull request for the whole task. Run `npm run ready`, push once. New files go in src/areas/crm.
- Look at the open pull requests first. If one changes a file you need, say so on the board and keep your
  change in that file small.

## The idea

A lead becomes a deal, a deal becomes an estimate or an invoice, and the accounting stays what it is.
Nothing is typed twice.

## What to build

1. Leads: name, company, email, phone, source, owner, notes. A lead is not a customer, so it is not in the
   customer list, the reports or any balance. Warn when the email, phone or tax number is already known.
2. Deals: title, lead or existing customer, expected amount with its currency, expected closing day, stage,
   owner, the reason when it is lost, and the labels of these books (company, branch, project ...).
3. A board with a column for each stage, and a list with filters and search. Moving a card works with the
   mouse, touch and keyboard. A business can name its own stages; won and lost always exist.
4. A page for each deal: details, notes, tasks, estimates, invoices, what is paid, and its history.
5. "Make an estimate" and "Make an invoice" from a deal. This makes the customer when there is none yet
   (after the duplicate check) and opens a draft with the known fields filled in. Two clicks or two people
   at once never make two.
6. Follow up: tasks with a day and a person, and a list "What to do today".
7. A forecast: open deals by month and stage, each currency by itself or converted with a stated rate. It
   says "expected" on every figure.
8. Commands for connected apps and Flo: read, and prepare changes that wait for a person.

## Use what is there, never a second one

- Tasks: src/areas/work (tasks.ts, TasksView). Add leads and deals as things a task can be about.
- Notes: RecordNotesPanel and src/lib/recordNotes.ts. History: CustomerActivityTimeline.
- Board: look at ProjectPipeline.tsx and share the parts instead of copying them.
- Customers, estimates and invoices: the existing commands and forms.
- The customer record has old fields pipelineStage, expectedRevenueCents, probability and score. No screen
  of ours seems to use them. Check that, keep the deal as the one truth, and do not build on them or
  delete them.

## Rules that may never break, each with a test

- A lead or a deal posts nothing: no journal entry, no balance, no tax, no change in any accounting report.
- Expected money never stands in the same total as real money.
- "Won" is not "paid". Won is said by a person; paid is read from the invoice.
- Income follows the accounting rules when an invoice is made, never the moment a deal is won.
- A company is one of the labels, not a customer. One customer can have deals for several companies.
- Losing or deleting a deal never changes or deletes an estimate, an invoice or a payment.
- Amounts are whole numbers in the smallest unit of their currency: test with dollars, yen and KWD.
- Another business gets nothing. A person limited to one company sees only that company's deals, also in
  totals, search, exports, Flo and connected apps. A viewer changes nothing.

## Screens

Phone width, dark mode, keyboard, English, Hebrew (right to left) and Spanish. Use the shared buttons,
dialogs and tables. Clear words for an empty list, loading, and a refused save. All examples are fictional
and from different kinds of business.

## Atomic CRM

(https://github.com/marmelab/atomic-crm, MIT) is a reference for ideas. Do not bring in its app,
login, database or design. If you copy a small part, keep its copyright and licence text and say so in the PR.

## Not in this pull request

the email inbox, sending mass emails, phone calls, and import from other CRMs.
Make the link from a lead or deal so that emails can be shown there later.

## Do not guess

which plans include it, limits, price, and how long leads are kept. Write the question in
docs/FOR_YOU.md with a safe default and go on. A new table needs a migration: write it and test it, but do
not run it on the live database. Do not merge.

## Done means

in a browser test on a real test database, a person adds a lead, makes a deal, moves it, sets a
follow-up, makes an estimate, wins it, makes the invoice and records the payment. The books show the invoice
and the payment only, and the deal shows "won" and "paid" as two things.

In the PR, "Needs independent audit" lists: access by company, the step from deal to customer and invoice,
the forecast by currency, and the migration.

## The design as it is since 28 Dec (#1978, #2008, #2015)

Read `docs/DESIGN_SYSTEM.md` (5 to 9 and 11) and `docs/UI_GUIDE.md` first. The guards fail on a new screen that does it another way:

- **Buttons:** `btn-primary`, `btn-tonal`, `btn-quiet`, `btn-danger`, 44 px high; `AsyncButton` with `loadingText` for work that takes time
  (`p19-*`, `areas-walk-*`). One main button for each screen. No copied class lists.
- **A button that works says so** ("Saving…") and carries `aria-busy`; Cancel and Close keep their name. No fixed `aria-label` on such a button.
- **Links in text** have `link-affordance`. Never on a button with a box, and never on an amount (`p13-text-action-cues`).
- **Windows:** `useDialog` and `useGuardedClose` (`src/hooks/useDialog.ts`): Escape, focus back, a question before typed work is lost. Long windows
  scroll in the middle and keep their buttons below, as in `MakeDepositDialog.tsx`.
- **Menus, filters and lists** as in section 9.1 (`p12-menu-variants`); tables with `TanStackDataGrid`, which is a named stop for the keyboard itself.
- **Loading, empty and refused** are three different things, each with its own words. Ask for data with `useLedgerCollections`; a list that is not
  loaded yet is never shown as empty.
- **The board:** moving a card also works without dragging (a menu "Move to…"), and says to a screen reader where the card went.
- Dates in the person's own format, words in English, Hebrew and Spanish, amounts with their currency.
- A rule in `src/index.css` never changes every link or every button of the program.

## How to work, so the review is one round

- Start the branch from `main` **after #2015 is merged**. Until then read, and write the design in the pull request text.
- An old test is never changed to fit new code. If it fails, the new code is wrong until AI #1 says otherwise.
- Look at the new screens yourself at 390 px and 1280 px, light, dark and Hebrew, before you push. AI #1 makes the reference pictures.
- Read the comments of AI #1 before every push, collect everything, and push once.

## After the CRM (owner, 28 Dec)

Do not wait for the next order. When the CRM pull request is ready for review, go on, one pull request at a time:

1. #1810, AI credits: the open points in AI #1's newest comments there (members can still read the real cost from the database).
2. #1958, the six tools that explain the books to connected apps: bring in `main`, fix what is red, add no new tools.
3. `docs/prompts/SEARCH-CONNECT-EMAIL.md`: search, then AI connections, then email. One pull request each.
4. Then the biggest gap in the program. Take it from `docs/OPEN.md` (highest severity first) and from what testers report, not from a new
   list of your own. Say on the board (#1697) which one and why in two sentences, and look first whether another agent has it.

Answers to a review come before new work. Never more than two pull requests that you still have to work on; one that only waits
for a review or for the owner does not count.
