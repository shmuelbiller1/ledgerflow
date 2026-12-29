# Prompt: a menu that opens by topic, and a CRM that can be tried

Owner, 28 Dec: "the whole frontend is a bit messy", "more tools has a long list", "it needs to be divided in topics that can be closed and open". For **AI #3**,
after #2048 and #2050 and **before** handing in files (`SETUP-FILES-ROUND.md` part 2). One pull request. `AGENTS.md`, `docs/UI_GUIDE.md` and
`docs/DESIGN_SYSTEM.md` hold.

## 1. "Show all tools" by topic

Today (`src/components/layout/AllToolsMenu.tsx`) it is one list of 44 tools. The heading comes from each tool's area, and the list keeps the order of
`APP_TABS`, so "Accounting" is a heading five times and "Bank" twice. Nothing closes.

- Topics that open and close, **each heading once**. Proposed: Every day (Overview, To review, Ask your books, Tasks); Sales (Sales, Estimates, CRM,
  Payments); Purchases (Purchases, Purchase orders, Inventory); Bank (Connections, Reconcile); Bookkeeping (Transactions, Accounts, Ledger, Fixed assets,
  Recurring, Credit notes, Intercompany, Advanced search); Month end (Close, Fiscal periods, Who did what, Questions about entries); Payroll and loans
  (Payroll, Time, Petty cash, Loans); Reports (Reports, Charts, Forecasting, Budgets, Projects, Insights); Settings and help.
- Only the topic of the open page is open at the start; what the person opens or closes is remembered on this device.
- The person's own order (dragging, Alt+arrows) works **inside** a topic; an order saved before is kept there.
- Finding a tool by typing shows the matches whatever is closed. Permissions and modules decide what is listed, as today. A topic with nothing in it is not shown.
- One place says which topic a tool is in, used by the menu, the phone's "More", the page buttons at the top and search. No second list.
- Keyboard and screen reader: each topic is a button that says open or closed. English, Hebrew, Spanish; 390 px and 1280 px, light and dark.

## 2. CRM

- **In the sample company nothing can be saved** ("This action needs a signed-in workspace"), so the page is always empty and cannot be tried. Let a guest
  add and move leads and deals in the sample books, as they can add other records there, with a few made-up ones at the start. What needs the server
  (making an estimate or invoice) says so before the person presses.
- The empty page says "Leads and deals. Expected money is not real money..." twice and shows a large empty box above the empty columns. Once, and no box.

## Done when

Pictures of the menu (closed and open) and of the CRM with sample deals at both widths; a browser test opens and closes topics with the keyboard and
reloads; no heading appears twice; a guest adds a lead, makes a deal and moves it, and nothing is sent to the server.

The other main screens follow later, one at a time; do not change them here.
