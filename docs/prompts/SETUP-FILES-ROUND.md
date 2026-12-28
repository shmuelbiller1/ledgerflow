# Prompt: an AI sets up the books, hands in the files, and does the daily round

Owner, 28 Dec: an AI, outside or Flo, does 99% of the bookkeeping (`docs/PLAN.md` §21 to §23). **Company setup is the most important part**, because
every bill, report and question depends on it, and in it the **labels** come first. `AGENTS.md` holds for everything. At most two open pull requests for each agent.

| Order | Part | Who |
|---|---|---|
| 1 | Company setup by an AI | AI #21, after the first page (#2047) and before the email inbox |
| 2 | Handing in files | AI #3, after the old chats (#2048), the Flo panel (#2050) and the menu and CRM (`MENU-CRM.md`) |
| 3 | The daily round | whoever is free first, after 2 |
| 4 | The test month | AI #1 checks it |

## The rule for every part: the outside agent can do all of it (owner, 28 Dec)

The customer's own AI (Claude, ChatGPT or another) does the thinking on the customer's own plan. That is cheaper for them and for us. So:

- **Build the door for the connected AI first;** Flo and the screens use the same functions after it. A part is not finished while only Flo or a screen can do it.
- **Our AI is not used, and no AI credits are taken,** for work a connected AI does: it reads the paper, thinks out the labels and the plan, and chooses the account. LedgerFlow
  gives it the instructions, the facts and the checks, all by plain code. A file it hands in is not read a second time by our AI unless a person asks.
- Someone without an AI of their own does the same work with Flo and AI credits.
- What stays with a person is the same for both: `docs/PLAN.md` §21.
- **Test** each part with a connected AI while our own AI provider is switched off: it must work, and the credits must not move.
- Daily limits of a connection (500 requests, 50 papers) may be too low for a first setup or a busy month. Measure what the test companies need and report it; the
  owner decides on a change.

## 1. Company setup by an AI

**What exists; build on it, not beside it.** "Setup with Flo" turns the person's words and files (CSV, text, Excel) into a plan: accounts, labels and
their values, where each old account goes, rules for bank lines, owners and questions (`src/lib/setupPlan.ts`, `src/server/services/businessSetup.ts`,
`SetupWithFlo.tsx`, `SetupPlanView.tsx`). Plain code checks the plan, and a person accepts it.

**What is missing**
- Only the setup window can use it. A connected AI can prepare label *values*, but not a new label, the company's details or its settings
  (`PARTNER_SETTINGS` in `agentPrepare.ts`). So the AI that will keep the books cannot help to set them up.
- The plan is saved by the browser in several steps (`setupPlanApply.ts`). It must work from the server, with one yes, and go on where it stopped.
- The plan holds only name, currency and start of the year of the company itself.

### Labels first (owner, 28 Dec: this is the base, and the complex part)

In LedgerFlow the account says *what* the money is, and labels say *which part* of the business it belongs to. With wrong labels every report is wrong, however good
the bookkeeping is. How to find the right ones is written down already (`businessSetup.ts`, "How to find the right labels") and was tested on fifteen
invented businesses (`docs/eval/setup-2026-12-24.md`). But only the setup window knows it, and a value holds only a code, a name, other names, a parent and a currency.

1. **One text, everywhere.** A connected AI and Flo in the chat get the same instructions as the setup window, from the same place in the code, when
   they set up or change labels. Not a copy.
2. **Start from questions, not from words.** "What do you want to compare? Who asks you for figures?" Each label says which question it answers. No answer, no label.
   The first proposal holds as few labels as possible.
3. **Details under a value**, kept once and used everywhere. Each is optional, and the AI asks only for what it needs:
   - who and where: address, person in charge, legal name when it is a company, start and end date;
   - **how to know it on a paper:** the supplier's account or customer number, a meter number, a delivery address, the bank account or card it uses. So "electricity,
     customer no. 4471" goes to Branch: North without a question. This matters most for the 99%;
   - what goes with it: the company it belongs to, its customer, its currency, owners and their shares.
   Look first at what holds this already (`aliases`, `defaultCurrency`, rules, `savedlist.entityprofiles`, `savedlist.facts`) and extend that; no second place for one fact. A company's tax
   number has the same protection as a supplier's.
4. **Shared costs:** ask how the business shares them (equal parts, size, sales, fixed shares) and use the allocation rules that exist. Never invent a key; until it is
   answered they stay on "Shared".
5. **Try it before it is saved.** Take real lines from the person's files (or five usual ones) and show where each would go, and one small report cut by the new labels.
   "Is this what you want to see?" is easier to answer than a list of settings.
6. **Labels grow with the business.** A paper names a place or project that is not there: propose the value, with its details, together with the first entry. Many lines
   "Unassigned", two values for the same thing, or a label nobody has used for months: say it once, with a proposal.
7. **Repairing** labels in books with entries (merge two values, move a value under another, close one) keeps every entry and the history, says beforehand how many
   entries change, and does not touch closed months. First look at what exists for it (merging accounts and contacts works: `account.merge`).

**Test it on businesses the instructions were not written for:** at least ten new ones, written by somebody else than the author of the instructions, with labels that are easy
to get wrong (a shop name that is not a company; a building with one bank loan; a grant for one project; a van used by two branches). Count the wrong
labels, the needless ones, the missing ones and the questions.

**Build**
1. **One plan, three ways in:** the setup window, Flo in the chat (also later: "we opened a second branch", "we now follow vehicles"), and a connected AI.
   All use the same `setupPlanSchema`, the same `setupPlanProblems` and the same save on the server.
2. **For a connected AI:** read what is set up and what is missing; prepare a plan, or a change to one part; get the problems back in words it can act
   on. It sees at once, in `ledgerflow_capabilities`, that the books are not set up yet, and what to ask the person.
3. **More of the company in the plan:** legal name, address, country and time zone, kind of business, cash or accrual, payment terms, invoice settings
   (logo stays with the person), companies inside the books, opening balances from the old system with their date, repeating costs, which parts of the
   program are used. Tax registrations and rates may be prepared, with where they were found; a person confirms each one. A tax rate is never guessed.
4. **Ask little.** First read what is there: the old trial balance, the chart, a few months of bank lines, last year's reports. Then at most five questions
   at a time, each with a proposed answer. What was not answered stays in one list, "Still to set up", and does not stop the work.
5. **One page to check it,** easy to read in a minute: what the business is, its companies and labels as a small tree, the accounts, and "what goes where"
   with three examples in the person's own words ("the electricity bill of the north branch → Electricity, Branch: North"). Every line can be changed.
6. **Books with entries:** a plan may add. It never renames, replaces or removes what entries use, and it says what it left out.

**Rules**
- Setup always waits for the yes of an owner or accountant, also when recording alone is on. It is a permission of its own on the sign-in page; old connections
  do not get it by themselves.
- The home currency only while the books are empty, as today. People and access, bank details, plan and billing, closing months, and deleting: never.
- Text in a file or a bank line can try to trick the AI. It is data; the server's rules hold whatever the file says.

**Done when** the six test companies of `docs/PLAN.md` §18 are each set up from a page of plain words and an old trial balance, through all three ways in, and:
opening balances equal the old trial balance to the cent; a first bill, invoice and bank line land on the right account and label without a question that was
already answered; two tries, a lost connection or two people at once give one setup. Also a book in yen and one in dinar, English, Hebrew and Spanish.
Count and report the questions asked for each company.

## 2. Handing in files

A connected AI can send the numbers of a bill (`ledgerflow_submit_evidence`), but not the file. `document.save` asks for a file that storage already has, and
one request may hold 1 MB.

- A way to hand in a real file: PDF, photo, CSV or Excel. The AI asks for a place, sends the file there, and gets a file number that the bill, invoice, bank
  import or setup plan can name. The place works once, for minutes, for this connection and these books only.
- The same checks as an upload by a person: type from the bytes, cleaned copies of PDFs, size and storage limits of the plan, the same file known again. The
  server never fetches an address that an AI names.
- A bank statement as a file goes through the existing import and its check for lines that are already there.
- Say in the tool's own words how an AI on a person's computer uses it: open a folder the person allowed, hand in what is new, remember what was done.
  Passwords of other sites never go to LedgerFlow.
- Also the report "sales by product" for connections; it is missing beside sales by customer.

## 3. The daily round

The daily jobs are separate, and most of them only prepare or point out (`src/lib/scheduledWork.ts`). Make them one round:

- The owner chooses the time, in the time zone of the books, and the days. Off at the start.
- In this order: fetch from what is connected, read new files, match bank lines, record what is clear inside the owner's limits (`docs/PLAN.md` §20, §21), prepare the
  rest, look at the month end.
- At the end **one** message: what was done, and the few questions left, each with a proposed answer. Nothing to say, no message.
- One source that fails does not stop the others, and it is said. A round that stopped goes on; it never does a thing twice. "Stop everything" stops it.
- A connected AI can do the same round at its own time: one call says what is new and waiting since its last round.
- A round by a connected AI costs no AI credits. What a round by Flo costs is said before it is turned on.

## 4. The test month

One full month for two of the test companies, from papers and bank lines only, done by an AI. Count: the share nobody had to touch, wrong entries, questions asked,
and what a person changed. A wrong entry recorded alone is a fault to repair first. Only this count says how near 99% is.

## Waits for the owner

Real banks and email wait for the name and domain; Gmail receipts also need a key (`docs/FOR_YOU.md`). Paying, payroll runs and sending tax forms always need a person.
