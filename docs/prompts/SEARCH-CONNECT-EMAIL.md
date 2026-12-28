# Prompt: search that finds everything, AI connections people know about, email that goes out

Owner, 28 Dec 2026. For **one** agent: AI #21, after personal pages (`docs/prompts/PERSONAL-PAGES.md`, all three parts, with what testers said) and the file moves (`docs/design/STRUCTURE.md`, part 5) it has started. Checked against the code by AI #1.
Read `AGENTS.md`, `CURRENT_WORK.md`, `docs/RECIPES.md` and the design part of `docs/prompts/CRM.md` first.

Three pull requests, one after the other. Start the next one when the one before it is ready for review. Say on the board (#1697) that you take them.

## 1. Search finds words and facts, not only pages

**How it is now** (`src/components/layout/CommandPalette.tsx`, `src/lib/featureSearch.ts`): pages, buttons and settings by name; entries, customers, vendors,
accounts, invoices, bills, items and projects by name, number and amount, but only those the browser has loaded. Everything else is not found.

**What a person must be able to type, and get the right answer first:**
- A word on a line of an invoice, bill, estimate or order; a note; an address, phone or tax number; the text read from a file; a task.
- Something from years ago that the browser has not loaded: the server searches. Look at how `search_records` for apps does it and share that code.
- Words of two kinds together: "acme 1,250", "rent march", "unpaid green". Small typing mistakes. English, Hebrew and Spanish.
- A question about the program ("how do I undo a payment", "change the logo"): the help article and the setting itself, opened at the right place.
- An answer to a figure question ("profit last month") opens the report for that period. The search never makes up or calculates a figure itself.

**How it looks:** one box, results in groups (your records, pages, settings, help), the best first, with the found word marked and a line that says where it
was found. "See all results" opens a page with filters. Nothing found: say so, and offer Flo with the same words. Phone, keyboard and screen reader.

**Never:** a result the person may not open. Another business, a hidden company, pay and bank details for a role without that right: not in the results, not in
the count, not in the marked text. Test this for each role. The same for text read from files.
**Fast:** first results from the browser at once, the server within half a second with 100,000 entries. If this needs an index, write the migration, test it, do
not run it. Do not send what people type to an outside company, and do not write it in a log.

## 2. A new person learns that their own AI can do the books

**How it is now:** Claude, ChatGPT and others can be connected, but the only place is Settings, Developer, behind a word most people never open.
- **When setting up new books:** one calm step, "Do you already use Claude, ChatGPT or another assistant?" Yes: three short steps with "Copy address". Not
  now: it goes on, and never blocks.
- **Later:** one line in "Finish setting up" and one card on the overview, until it is done or dismissed. Once dismissed it does not come back.
- **Where they look for it:** a page of its own, "Connect your AI", in Settings beside the other connections, found by search with the words people use (AI,
  Claude, ChatGPT, assistant, robot). Developers keep their page; this one has no technical words.
- **It says what is true:** what the app may see, that it prepares and a person accepts, how to stop it, and that LedgerFlow never sees the password of the other
  account. Only the names of apps that were really tried. Steps for each app are checked by hand on the day, because they change.
- An owner sees it. Someone who may not connect apps reads who can. Help article, three languages, and a test of the whole way with a fake app.
- Count how many people see, start and finish it, without what is in their books.

## 3. Email that goes out by itself: sign-in, invoices, reminders

**How it is now** (`src/server/services/mailer.ts`): one place sends everything through Resend, Postmark or SendGrid. No key is set, so nothing goes out.
Supabase sends the sign-up emails itself, a few an hour.
- **Add SMTP as a fourth way** (port 587 with STARTTLS, or 465 with TLS), so any mail service works with a host, a name and a password. Settings only from the
  environment. Never port 25, never without encryption, and the certificate is always checked. Same rules as the other ways: idempotency, limits, "not known
  whether it went" is never sent twice.
- **Never a mail server of our own.** Our host blocks port 25, and mail from an unknown server lands in spam.
- **A page for the platform owner:** is sending on, from which address, do SPF, DKIM and DMARC of the domain pass, a button "Send me a test", and the last
  failures in plain words. Keys are never shown.
- **One page in `docs/`** with the steps for the owner after buying the domain: the service, the DNS lines, Vercel, and the same sender in Supabase for sign-up,
  new password and email change.
- **Invoices and reminders:** the name of the business as sender, replies go to the business, the state (sent, arrived, bounced) on the invoice.
- **Security news by email:** new device, new password, two-step sign-in switched off, a new app connected. Without links that ask for a password.
- **Sign-in codes by email:** do not build this as the second step. Whoever has the mailbox can already reset the password, so it protects little. The
  authenticator app stays. Write in `docs/FOR_YOU.md` what email may be used for, with this default.
- Each business sending from its own mailbox is a later step. Write the question down, do not build it.

## For all three

Fictional examples from different kinds of business. Amounts always with their currency. No old test is changed to fit new code. Look at every new screen at 390
and 1280 px, light, dark and Hebrew. Do not guess price, limits or how long something is kept: write it in `docs/FOR_YOU.md` with a safe default. No migration
on the live database, no merge. Under "Needs independent audit": who sees which result, the connection step, and the sending code.
