# TRACKER — plans, batch cards and essays from 24 Sep to mid-Nov 2026

Moved out of `docs/TRACKER.md` on 29 Nov 2026 by AI #1 (nothing deleted). None of these sections had an open item; the open backlog stays in TRACKER. The 24 Sep "working straight on main" header here is **out of date**: code goes through PRs (CLAUDE.md).

# NOW — working straight on `main` (2026-09-24, late)

**How we work now (your rule, in CLAUDE.md):** Claude commits and pushes directly to `main`.
No feature branches, no pull requests. GitHub CI runs weekly and by hand only (5 Oct: Actions
minutes); Claude and Codex run all checks locally before pushing. **Vercel deploys by
itself from GitHub about a minute after each push** (connected 2026-09-25) — Claude no longer
deploys by hand; database migrations are still applied to Supabase by Claude.

**Order you asked for:** all 864 items. First the LAUNCH list (112), then QUALITY (105),
then the 488 LATER items. Claude works through them in that order and ticks them off below.

### Done this session (all on `main`, tested: type check, 411 unit tests incl. database,
### 33/33 browser tests, build)
| Item | What |
|---|---|
| AI #8 (G-1..G-16, G-20..G-24, F-46, F-47) | Bilingual EN/HE help docs & 20 searchable how-to guides, guided first-month hub + Day 1/3/7 templates, IL/US 1-year balanced guest sample books + sandbox reset guard, weekly changelog, modules & keyboard shortcut reference sheets, WCAG 2.1 AA statement + EN/HE translation coverage tool, `/status` + `/c/<token>` portal + grouped notifications + owner feedback triage, dark-mode print light-paper override, Group Summary CSV export, and browser E2E specs for `W1`, `W10`, and `W12` (`docs/verification/ai8-verification-2026-10-20.md`) |
| K-02 | Items on invoice lines: pick by name/SKU, price + cost filled, free text unlinks (tested) |
| J-07 | Sales by Item: issued invoices only, base currency, real cost of goods sold or "(est.)", "No item" row, dark mode (tested) |
| J-12 | Journal Sheet: posted entries only, base currency, unbalanced list, dark mode (tested) |
| W-03 | Cost of goods sold on invoices fixed (no FX mistake, missing accounts don't block the invoice → "Cost not recorded · Retry"); **stock now goes down on sale and back on void/edit/delete**, same database transaction; an entry can't be reversed twice (7 database tests) |
| L-81 | SECURITY restore can't touch other workspaces (earlier today) |
| L-82 | Removed AI Studio fallbacks: errors were reported as success; in-memory billing copy |
| L-90 | SECURITY viewers could post/edit/reverse/close periods via the server; any member could add/remove members, create API keys, start billing; labeling read other workspaces' accounts — all fixed + tests |
| L-93 | Express 5 (merged on main by Dependabot) made main's type check fail and would crash at startup — fixed |
| Banking 1 | Y-09 Y-10 CA-01: pay invoices/bills from a bank line, split a bank line. Fixed: **statement import always failed** (browser can't write bank lines); **Receive payment failed** without account mappings; payment records lacked the fields reports read |
| Credits | K-09 K-10 BA-09..13: apply credits to open invoices/bills, refunds, Apply/Refund buttons. Fixed: creating credit notes failed; **payments were counted twice** when a paid invoice/bill was edited; partial updates (Retry) were rejected |
| Report shell | N-01 N-02 N-06 N-09 N-11 I-18: one fiscal-aware period for all reports, compare previous period / last year, shareable link, Print/PDF; `npm run scaffold:report -- Name` (the scaffold script was broken and works again) |
| Banking 2 | L-92 + Y-08: bank connections belong to the workspace, expired bank logins can be reconnected · K-20: Undeposited Funds + "Make deposit" · Y-03: saved CSV column layouts per bank |
| Bulk import | K-01 (= M-18 BK-01 BK-05 BK-06 CA-11): Settings → Import Data — customers, vendors, items, accounts from CSV/Excel; columns matched by name; every row checked, all or nothing; duplicates skipped; items' opening stock posted; undo keeps records already in use (12 tests) |
| Period close 1 | R-01 R-02 R-03 R-08 R-10 BA-15: one lock rule (hard close, soft close for bookkeepers, partial unlock) in database + server + screens; close / reopen (reason; owner for hard) / unlock only through the server, audited; checklist with sign-offs; drafts block the close. Fixed: the close screen never loaded invoices/bills/bank lines; a lock on the 28th closed the month; "clear lock date" only changed the screen; bookkeepers could close months (11 tests) |
| Notifications | S-01 S-03 S-04 S-06 S-14 S-19 + bounces: real notifications from the server (one per person, stored in the database, live bell): invoice emailed, invoice overdue (daily), customer payment received, email bounced / marked spam, bank connection expired, person invited / joined. Each person marks their own read and chooses which types they get (bell → gear). Only their own are visible (database rules tested). **The old bell showed made-up alerts kept only in the open page** |
| Trust 2: privacy and errors | L-10: Settings → Security → "Download my data" (profile, workspaces and roles, notifications, sign-ins, own audit entries; tested). L-14: crashes inside a screen are now reported too (the view boundary caught them silently); browser errors were already stored with a daily digest. BJ-04 BJ-06 BJ-08 BJ-09: `docs/privacy/` — personal data inventory, retention, sub-processors, DPA template (for a lawyer to review). AD-02: guard test that effects starting timers clean them up |
| Trust 1: deleting and restoring | L-07 L-09 L-124 L-130: a backup now holds the whole books (credit notes, vendor credits, bank lines, journal entries, purchase orders, employees, pay runs, numbering… were missing) and restoring it brings the trial balance and documents back exactly (database test); a backup can't rewrite closed periods. Deleting a workspace removes its data from every table (bank connections with their tokens, API keys, members, notifications… were left behind), with a guard so a new table can't be forgotten; the audit trail stays. Deleting an account hands shared workspaces to another owner or stops and says who to make owner first, schedules workspaces only you use for deletion (30 days), and removes personal data (tested). "Undo deletion" could never run: the backup import used the same address; it has its own now, with a "Keep this workspace" banner, and a guard test finds any two routes on the same address (it also found reports mounted twice). The Security screen's instant "purge" (wiped the books at once, no recovery) is now the 30-day "Delete workspace"; instant clearing is for demo data only |
| Accessibility 2 | E-23 E-27: an invoice can be opened, filled in and saved with the keyboard only (browser test); 45 clickable rows/headers/menus answer Enter and Space or are marked as plain containers. Text contrast checked by axe on 6 screens in light and dark (new browser test with a baseline that may only go down): failures went from 5–44 per screen to 0–4. Causes fixed (**L-129**): `dark:` styles followed the computer's setting instead of the app's theme; the accent colour was the same in both themes (brass text about 2:1 in light); muted grey text just under the minimum in both themes |
| Dates and errors | I-12: dates on screen follow Preferences → Date Display Format (it changed nothing before: **L-128**), with "Oct 02, 2026" as a choice and the default; inputs and files stay YYYY-MM-DD (tested in 3 time zones). BO-07: failed saves and loads say what happened and what to do (closed period → reopen in Month-End Close, no permission → ask an owner, session ended, offline, duplicate, unbalanced, invalid…) instead of "SYSTEM ERROR: CREATE" and a database message (tested) |
| Accessibility 1 | E-02 E-03 E-07 (most) E-04 E-22 E-29: 142 form labels are now linked to their fields (`Labelled`, unique id per field, same look; done by a codemod), icon-only buttons and switches have names, empty action-column headers say "Actions", backdrops are no longer fake focusable buttons; every keyboard-focused control shows a ring; "Skip to content" is the first Tab stop (it was skipped: the sub-navigation's scrollIntoView moved the browser's Tab starting point); browser test. Lint warnings 2,612 → 2,420 |
| Loading and confirmations | I-01 I-02 I-05 I-07 I-08 (AA-02): one data status line above every screen says what is loading, what failed to load (with "Try again") and which lists are cut at their limit (the old banner said "2,000 of N"); Sales, Purchases, Payments, Credit notes, Estimates, Recurring and Data Health show "Loading…" instead of "nothing here" (Data Health said "Everything checks out" before checking); guard test. Void and delete name the record and ask first (voiding an invoice happened on one click); Delete only on draft bills (the database refuses the rest). Invoice and bill dialogs ask before discarding unsaved changes. Removed the "seed demo data" button that wrote 20 fake records into a real workspace (**L-127**) |
| Money dialogs | H-01 H-02 H-03 H-04: component tests (jsdom + Testing Library, `src/tests/*.test.tsx`) for the invoice, bill, payment and bad debt dialogs check what each saves or sends: lines, tax on top or included, totals, numbers kept on edit, approval limit, allocations, refusals. Fixed **L-125** (invoice dialog: a customer typed but not on the list was saved as a made-up customer id; editing wiped the memo, terms and email text; currency defaulted to USD in any workspace) and **L-126** (payments: "apply" paid the newest invoices first, and drafts were offered though the server refuses them) |
| Speed at scale | C-14 C-16 (C-15, AA-06 partly): screens ask for the data they read (`useLedgerCollections`); the ledger and chart of accounts load when a workspace opens, everything else the first time a screen needs it, then stays live; a guard test fails if a screen reads data without asking. Live lists now fetch **only the rows that changed** (by `updated_at`), not the whole list after every edit (tested on a fake database). Fixed **L-121**: balances and reports used only the last 12 months of entries, and invoices/bills loaded only on a few tabs (Reports, Data Health and the dashboard saw none or an old copy); editing a document whose list wasn't loaded now reads it from the database instead of posting a partial one. Removed 6 listeners nobody read and **L-122** (a writer that failed on every balance change) |
| Data health | Z-07 Z-08 Z-09 Z-10 Z-14 Z-15 Z-32: Data Health now runs 11 checks from one list (`src/lib/dataChecks.ts`): entries that don't balance (with exchange rates), lines on missing accounts, duplicate invoice numbers, the same vendor bill entered twice, future-dated entries, empty invoices or lines without an account, overpaid invoices, foreign documents at rate 1, negative stock, recurring schedules with problems, invoices long overdue; each says what to do and opens the record. **Links to any record** (`#sales/invoice/<id>`) open the screen and highlight it (transactions open directly). Invoices and bills can now be **edited from the lists**. Fixed **L-120** |
| Tax 2 | T-03 T-06 T-07: the Tax return screen shows 9 boxes in the home currency (tax on sales, reverse-charge tax due, total due, reclaimable, net to pay, sales and purchases excluding tax, zero-rated and exempt sales), sales and purchases by treatment, and "File this return" (owners/accountants) keeps an unchangeable copy on the server; later changes in that period show box by box. Reverse-charge bills post the tax as due and reclaimable. Fixed **L-118** (credit notes never reduced the tax owed) |
| Tax 1 | T-01 T-02 T-04: tax codes with parts (GST + PST), a part on top of the others (compound), and how the amount is reported (taxed, zero-rated, exempt, reverse charge, out of scope), edited under Taxes. Invoices and bills pick a tax code, prices with or without tax, and show subtotal, discount, each tax part and the total in the document's currency; the PDF too. Fixed **L-113** (tax added on top was never billed), **L-114** (server dropped discount / tax-inclusive / bill currency), **L-115** (every line posted to one account), L-116, L-117 |
| Recurring + POs | BE-03: recurring schedules can be paused, resumed and deleted; a recurring invoice now becomes a **draft invoice** to check and send (team notified); a recurring entry is posted only with real, balanced accounts, otherwise the schedule shows why. BE-11: purchase orders are saved, goods received are recorded on them, "Create bill" opens the bill filled from the order (received quantities), and the 3-way match compares all three. Fixed **L-111** (recurring invoices wrote blank-account entries with no workspace) and **L-112** (orders were never saved) |
| Online payments | K-11: the emailed invoice link lets the customer pay by card; Stripe's confirmation becomes a real payment (payment record, invoice paid, one ledger entry in the home currency into a "Stripe Clearing" account, team notified); replays ignored; overpayment stays as a credit. Fixed **L-109** (the old handler guessed accounts and kept no payment record) and **L-110** (payments on foreign-currency invoices were booked unconverted) |
| Reminders | BE-01 K-26: payment reminders emailed every morning on the days set in Settings → Emails & Reminders (workspace's own date, next step only, once a day); "Reminders on / No reminders" switch per customer. Fixed: **L-107 the "+" on a customer row saved an empty invoice** instead of opening the form; **L-108 every customer showed a made-up "Preferred Partner" label** |
| Email 1 | S-01 BL-01 BL-03 BL-05 BL-08 K-08: invoices and reminders emailed by the server (writers; drafts refused; invoice currency; PDF), templates per workspace with preview (Settings → Emails & Reminders), plain-text part, send log per invoice, bounce/complaint reports skip that address. **L-106: emailing an invoice never worked** (no login token sent); the three copies of the email-provider code are now one |
| Period close 4 | CA-03: repost check in Month-End Close (missing, doubled, left-over, wrong-amount entries) with Repost. **L-105 fixed: foreign-currency invoices, bills, credits and payments were converted twice in the ledger** (EUR 100 at 1.10 booked as 121.00) |
| Period close 3 | K-19: bad debt write-off keeps the sale (the old one voided the invoice **and** booked the loss: counted twice), base currency, reversal when the customer pays |
| Period close 2 | R-06: month-end depreciation run (one entry, catch-up, runs once). Fixed: **the Fixed Asset Register saved nothing** (assets and "posted" depreciation lived only in the open page) |
| Database rules | L-100 **time zone and fiscal year couldn't be saved** · L-101 **adding a customer failed** · L-102 **applying a chart-of-accounts template failed** (now done by the server) · guard test: every field the app saves must be allowed by the database (applied to Supabase) |

### New findings (added to the tracker)
- L-91 Fake "success" endpoints: POST/GET /api/v1/ecommerce, marketing, helpdesk, hr,
  manufacturing, universal-ops echo made-up data (used by the API Hub demo). Decide: delete
  or label as demo (shortcut 9).
- L-92 Plaid bank connections are stored per user, not per workspace; /sync returns all of
  a user's banks. Fix with the banking prompt.
- L-94 Invoice postings are built in the browser and the server checks them (balanced,
  accounts in the workspace, period open, role) but doesn't recompute them from the invoice.
  Later: build invoice/bill postings on the server (document engine, shortcut 2).

### Next (in order)
1. ~~Report shell~~ done (N-08 cash vs accrual, N-03 period columns, N-10 column chooser: later).
2. ~~Credits, refunds, quick payment~~ done → banking (all done; CA-05 finance books later) → period close → notifications/email → tax
   depth → data-health checks → speed at scale → forms → trust & compliance → clean-up.
3. Then QUALITY, then the 488 LATER items.

## Vercel status (2026-09-24, Claude has Vercel access)

- Project `ledgerflow` (prj_C93KYrrMjnqgmYzHKC3gcnYZkekg) builds and deploys this branch:
  **https://ledgerflow-one-pearl.vercel.app** (Vercel login required for now: deployment protection).
- Set by Claude: `NODEJS_HELPERS=0`, `SESSION_SECRET`, `INVITE_SECRET`, `CRON_SECRET`, `SYSTEM_SALT`
  (random; generated in this session; replace SYSTEM_SALT before real data if wanted).
- Stripe / currency / tax keys are optional now (features say "not set up yet").
- The Claude Vercel connection can't link GitHub, read build logs or open the site (team scope);
  deploys are triggered by Claude directly from the branch.

## Your steps (about 5 minutes)
1. **Connect the database:** Vercel → project ledgerflow → **Storage** → Connect Database → pick the
   Supabase **ledgerflow** database → Connect (Production + Preview). This adds POSTGRES_URL,
   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET. Then tell Claude → redeploy.
   Without it the API part of the site stops at startup ("database URL missing").
2. **Connect GitHub** (so pushes deploy by themselves): Settings → Git → Connect → shmuelbiller1/ledgerflow.
3. **Supabase sign-in URLs:** supabase.com → ledgerflow → Authentication → URL Configuration →
   Site URL `https://ledgerflow-one-pearl.vercel.app`; Redirect URLs add
   `https://ledgerflow-one-pearl.vercel.app/**` and `http://localhost:3000/**`.
4. Optional: re-authorize the Claude Vercel connection for the whole account ("shmuelbiller-1426's
   projects" scope) so Claude can read build/runtime logs and link GitHub itself.
5. Before real users: custom SMTP sender in Supabase (built-in one sends only a few emails/hour).
6. Leftover settings from the old example file (FIREBASE_PROJECT_ID, SQL_*, JWT_SECRET) are unused
   and can be deleted.

## Next after the deploy works
1. Smoke test on the live address: sign up, confirm email, create a workspace, invoice, report.
2. PROMPT K3 and PROMPT R (below) — now done by me directly.
3. Launch list as before (THE FASTEST WAY).

## Found during the migration (added to the tracker)
- L-81 **SECURITY** workspace restore (`POST /api/v1/workspaces/:id/restore`) writes backup rows by
  their own ids with merge: a crafted backup could overwrite another workspace's document with
  the same id. Fix: refuse ids that exist in another workspace (or re-key them).
- L-82 Remove the AI Studio "IAM" fallbacks left in server.ts (`isIamConstraintError`, 7 places)
  and billingRoutes (now dead code on Postgres).
- L-83 Database TLS: set `DATABASE_CA_CERT` (Supabase dashboard → Database → SSL certificate) so
  the server verifies the database certificate (today: encrypted, not verified).
- L-84 Custom SMTP sender before launch (see E).
- L-85 Two-step login management: show "on/off", remove an authenticator, recovery codes.
- L-86 Move `lf_ws_role`, `lf_mfa_ok`, `lf_assert_table` to a private schema (Supabase advisor
  warns they're callable; they only reveal the caller's own role / status).
- L-87 Large lists sort by `data->field` (jsonb), so the date indexes help filtering but not
  sorting; fine at launch sizes; revisit with C-14/C-15 (load per screen and by date).

# THE FASTEST WAY: 705 open items → about 12 prompts to launch

Counted from the list below (2026-09-24). Most of the 864 items came from comparing
LedgerFlow with 12 big open-source products, so they describe **everything any accounting
product has ever had**, not what your first customers need.

| Bucket | Open items | How it gets done |
|---|---|---|
| **LAUNCH**: needed before the first paying customers | **112** | ~11 big prompts (below) |
| **QUALITY**: `any`, big files, array keys, accessibility labels, component tests | **105** | one "before launch" batch, mostly by **tools** (eslint --fix, codemods, the Field layer, the registry test), not one by one |
| **LATER**: build only when a customer asks | **488** | not now. Kept as a backlog. When a customer asks for something, it becomes 1 prompt (often just config, once the engines exist) |

Biggest "later" groups: 32 extra ERP tools (CA) · 31 extra features (K) · 31 banking/contacts
extras (Y) · 30 API/integrations (Z) · 29 extra reports (CB) · 20 entities (M) · 16 industry
verticals (BI) · 16 invoice-ninja features (CC) · 14 enterprise SSO etc. (P) · payroll (U 11),
projects (V 9), fixed assets (X 9), inventory depth (W 8).

## The 11 launch prompts + 1 clean-up (in order; each closes 4–22 items)

| # | Prompt | Items |
|---|---|---|
| 1 | **K2** (ready): date bug, items on invoices, automatic COGS, Sales by Item, Journal Sheet | L-79 · W-03 · K-02 · M-01 · J-07 · J-12 |
| 2 | **Report shell** (shortcut 4 core): one shell with date presets, compare to previous period/year, cash/accrual, as-of, PDF + permalink; move existing reports onto it; `scaffold report <Name>` generator | N-01 N-02 N-06 N-08 N-09 N-11 · J-06 J-09 J-11 J-13 |
| 3 | **Credits, refunds, quick payment** (easy now that customer/vendor screens are shared) | K-09 K-10 BA-09 BA-10 BA-11 BA-12 BA-13 |
| 4 | **Banking**: payment reconciliation, split a bank line, match one line to many invoices, saved CSV column maps, bulk import, undeposited funds, feed re-auth | CA-01 CA-05 Y-03 Y-08 Y-09 Y-10 K-01 K-20 |
| 5 | **Period close**: checklist + sign-off, soft/hard close, lock by role, partial unlock, depreciation run, unposted drafts, repost ledger, bad debt | R-01 R-02 R-03 R-06 R-08 R-10 BA-15 CA-03 K-19 |
| 6 | **Notifications + email** (small event bus): invoice sent/overdue, payment received, bank feed down, invites, opt-out, bounces, send log, templates, reminders/dunning, payment links, recurring pause, PO → bill | S-01 S-03 S-04 S-06 S-14 S-19 · BL-01 BL-03 BL-05 BL-08 · K-08 K-11 K-26 · BE-01 BE-03 BE-11 |
| 7 | **Tax depth** (your market decides which): compound tax, tax groups, reverse charge, zero-rated vs exempt, return boxes, filed-return snapshot | T-01 T-02 T-03 T-04 T-06 T-07 |
| 8 | **Data-health checks** (shortcut 11): duplicate invoice/bill numbers, future-dated, empty invoices; deep links to any record | Z-07 Z-08 Z-10 Z-14 Z-32 |
| 9 | **Speed at scale**: load data per screen and by date, not everything at login | C-14 C-15 C-16 AA-06 |
| 10 | **Forms and screens users touch** (shortcut 7 Field layer + loading/error/empty states + money-modal tests) | I-01 I-02 I-03 I-07 I-08 I-12 · BO-03 BO-07 · E-02 E-03 E-04 E-07 E-22 E-23 E-27 E-29 · H-01…H-04 |
| 11 | **Trust & compliance**: backup restore test, retention, account deletion, GDPR export, error reporting, status page, i18n decision, onboarding, deposit rule, tax recompute `--apply`, dependency fixes | L-06…L-10 L-14 L-17 L-18 L-19 L-80 · BJ-04 BJ-06 BJ-08 BJ-09 · B-01 B-05 B-06 · AD-02 AE-04 AF-03 |
| 12 | **Before-launch clean-up** (tools do most): ESLint gate back on, `any` removal, protect `main` | QUALITY bucket + L-67 |

## Three more ways to go faster

1. **Chain prompts, and check with me less often.** GitHub shows a ✔ or ✖ next to each commit.
   If it's ✔, paste the next prompt straight away. Come back to me when it's ✖, or every 2–3
   prompts. I'll keep the next 2 prompts ready at the top of this file.
2. **Generators instead of AI-written boilerplate.** `scripts/scaffold.js` already creates
   plugins and algorithms. Prompt 2 adds `scaffold report <Name>` (view + pure function +
   test + registry entry), and later `scaffold entity <Name>` (the 7 places). Boilerplate
   then costs zero AI usage and never forgets a place.
3. **Optional: one AI instead of two plus a relay.** Right now it's you → Gemini in AI Studio
   (no git, can't run the rules or browser tests) → GitHub → me checking → next prompt. I can
   also make the changes directly in this repository, run all 7 checks including rules and
   E2E, and push. That removes the copy-paste and the "old copy" problems. The trade-off is
   that it uses your Claude usage instead of Gemini. Your choice. Staying as-is works fine too.

---

## The 15 shortcuts — status

| # | Shortcut | Status |
|---|---|---|
| 0a | CI running | ◐ build mode; only the new time-zone step is red, a real bug — PROMPT K2 Part 0 (tested) |
| 0b | Ratchet | ✔ all 10 numbers measured for real (incl. server.ts, untested views: 77) |
| 0c | AI endpoint | ✔ real AI, login first, workspace required, credits + refunds, no invented data, chat + blueprint |
| 1 | Customer/vendor mirrors | ◐ aging report shared; lists and detail pages separate (fine for now) |
| 2 | Document engine | ☐ |
| 3 | Entity framework | ◐ `defineEntity` exists, used by the registry; generates nothing yet |
| 4 | Report engine + shell | ◐ `PartyReportLayout` + report math in `computeReports.ts` with tests; next: one shared shell (compare, export, permalink) |
| 5 | Event bus | ☐ |
| 6 | `useCollection` data hook | ◐ 1 screen (Audit Log) |
| 7 | Field / CommandForm | ◐ one form, generated from the command's own schema |
| 8 | Registry smoke + accessibility | ✔ every view mounts and passes its accessibility limit |
| 9 | Delete / defer decisions | ⏸ **waiting for you** (~71 items) |
| 10 | Mechanical cleanup via ratchet | ◐ (measured 26 Nov, `quality-baseline.json`) `any` 1,287 → **0** · UTC dates 40 → **6** · array keys 64 → **0** · console.log 8 → **0** · files > 800 lines 15 → **0** · views without a registry smoke test 77 → **0** · suppressions **0** · direct DB writes **0**. Still above zero: UTC dates **6**, raw tables **2**, hand-typed API calls **5**, `server.ts` **187** lines |
| 11 | Data-health checks registry | ☐ |
| 12 | Import adapter registry | ☐ |
| 13 | Money display | ✔ one rule (`formatCurrency` takes cents), guard test bans `/100` |
| 14 | Algorithm registry | ◐ **52 algorithms already registered** (I said 5 earlier — that was wrong) |
| 15 | AI-built tools | ✔ first slice done: rules builder safe, server rejects unknown categories, tested |

## The full list — 864 items

| Part of the list | Done | Partly | Total |
|---|---|---|---|
| Fixes & safety (A, B, C, AA–AI, L) | **144** | 4 | 172 |
| Code quality (D–I) | 6 | 4 | 143 |
| New features (J onward) | 10 | 3 | 549 |
| **All** | **160** | **11** | **864** |

```
PROMPT K3 — Finish K2: fix 2 one-line errors, automatic cost of goods sold, make the 2 new
reports correct and tested.
You are the one editing the code (AI Studio, no git). Do the parts in order.

BUILD MODE: only real safety checks block (type check, tests, build). ESLint warnings
don't. Don't add new `any` (the quality counter test fails on it).
CHECKS — light: while working, only the test file you changed
(npx tsx --test src/tests/<file>.test.ts). ONE full check at the very END, and it must pass:
  npm run lint:types && npm run build && npm test 2>&1 | grep -E "^# (tests|pass|fail)|not ok"
Fix a failure, then re-run only that check. Never `sleep`. Skip test:rules / test:e2e.
RULES: edit files as they are now · npm only · delete bun.lock if it's the only failure ·
never change existing tests' numbers · never raise quality-baseline.json · AGENTS.md: every
report filters with isPostable() and sums with lineAmount(); money via documentMath;
accounts via resolveAccountRole; show money with formatCurrency(cents), never /100.

===== PART 0 — CI is red (2 tiny fixes) =====
0a. src/components/reporting/SalesByItemReportView.tsx:3 — add `cn` to the import from
    '../../lib/utils' (it's used on line 136; without it the report crashes).
0b. src/components/reporting/JournalSheetReportView.tsx — `(tx: any)` (~line 83) and
    `(line: any, lIdx: number)` (~line 122): remove the `: any` (TypeScript infers the type).

===== PART A — finish items on invoice lines =====
A1. src/components/sales/InvoiceModal.tsx datalist option text (~line 415) shows a stray "$"
    and divides by 100. Make it:
      {i.sku ? `[${i.sku}] ` : ''}{i.name} · {formatCurrency(i.unitPriceCents)} · stock {i.quantityAtHand}
A2. Move the "picked an item → fill the line" logic into a pure function
    applyInventoryItem(line, item) in a new src/lib/invoiceLines.ts (sets itemId, rateCents,
    unitCostCents, amountCents = Math.round(quantity × unitPriceCents)) and call it from the
    modal. When the inventory list is empty, show "No items yet — add one in Inventory"
    under the field.
A3. Test src/tests/invoice-lines.test.ts: applyInventoryItem fills the line; a free-text
    line (no item) is unchanged; quantity 3 × 1250 → 3750.

===== PART B — automatic cost of goods sold (W-03) — unchanged from K2 =====
B1. src/server/routes/inventoryRoutes.ts POST /cogs (line 14): accept optional
    sourceInvoiceId and sourceLineId (zod) and store them on the ledger transaction as
    metadata.cogsForInvoiceId / metadata.cogsForLineId.
B2. New src/services/cogsService.ts → postInvoiceCogs(invoice, accounts, workspaceId):
    skip draft/void; for each line with itemId call POST /api/v1/inventory/cogs with header
    Idempotency-Key `${invoice.id}_${line.id}` and body { workspaceId, itemId, quantitySold:
    line.quantity, inventoryAccountId, cogsAccountId, date: invoice.date,
    sourceInvoiceId: invoice.id, sourceLineId: line.id }. Accounts: resolveAccountRole(a)
    === 'inventory' / 'cogs'. If either is missing, skip and show the toast "Add an Inventory
    and a Cost of Goods Sold account to record the cost of items sold". A non-whole
    quantity or a refused call ("Insufficient inventory stock") → don't block the invoice;
    set metadata.cogsPending = true on it. Call it in src/hooks/useEntityOperations.ts right
    after LedgerPostService.postInvoiceLedger(...) succeeds (lines ~114 and ~214).
B3. Invoices with metadata.cogsPending show a "Cost not recorded" badge in the invoice list
    with a "Retry" button (calls postInvoiceCogs again; clears the flag on success).
B4. Void: new POST /api/v1/inventory/cogs/reverse { workspaceId, invoiceId } in
    inventoryRoutes.ts (zod; owner/accountant/bookkeeper via getWorkspaceUserRole like
    paymentRoutes.ts). In ONE Firestore transaction: find the workspace's transactions with
    metadata.cogsForInvoiceId == invoiceId that aren't reversed yet, write a reversal for
    each (lines negated, metadata.reversesTxId) and add the quantity back to the item.
    A second call does nothing. Add the query's index to firestore.indexes.json. Call it
    from useEntityOperations when an invoice changes to 'void'.
B5. Tests (mock db like src/tests/payment-atomicity.test.ts): sell 3 at cost 400 → COGS
    +1200, inventory −1200, stock −3 · same key again → nothing new · reverse → reversed,
    stock +3, second reverse does nothing · no COGS account → skipped with the message ·
    not enough stock → cogsPending.

===== PART C — make the 2 reports correct + tested =====
C1. New src/server/reports/itemReports.ts:
    computeSalesByItem(invoices, items, transactions, start?, end?):
    - skip draft/void invoices; filter by invoice date
    - sales = toBaseCents(line.amountCents, inv.exchangeRate) (from partyReports.ts)
    - quantity as given (0 stays 0)
    - cost = the real COGS postings for that invoice line (transactions with
      metadata.cogsForInvoiceId / cogsForLineId, isPostable + lineAmount); if there are
      none yet, estimate quantity × unitCostCents and set costIsEstimate: true
    - lines without itemId → one "No item" row
    - returns rows (item, sku, qty, salesCents, costCents, marginCents, marginPct,
      costIsEstimate) + totals
C2. Same file: computeJournalSheet(transactions, accounts, start?, end?): keep only
    isPostable(tx) transactions (today drafts are counted); amounts via lineAmount(line, tx);
    returns one entry per transaction (date, description, lines with account name, debit,
    credit), totals, and the list of unbalanced ones.
C3. Both views call these functions (no math left in the screens). Sales by Item shows
    "(est.)" next to estimated costs. Use the theme colors other reports use (var(--surface),
    var(--line), var(--ink), …) instead of bg-white / text-neutral-*, so dark mode works.
C4. Test src/tests/item-reports.test.ts with every number checked by hand: 2 items + a
    "No item" line, one EUR invoice at 1.1, a draft and a void invoice (ignored), one line
    with real COGS postings and one estimated; a balanced journal, an unbalanced one, and a
    draft transaction that must not appear.

===== REPORT =====
The final check (type check, test count, build), then per part "done" or what's left.
```

### Ready after K3 — PROMPT R (report shell: launch prompt #2)

```
PROMPT R — One report shell: real dates, compare, permalink, print; plus a report generator.
You are the one editing the code (AI Studio, no git). Do the parts in order.
BUILD MODE: only real safety checks block (type check, tests, build). ESLint warnings
don't. Don't add new `any` (the quality counter test fails on it).
CHECKS — light: while working, only the test file you changed
(npx tsx --test src/tests/<file>.test.ts). ONE full check at the very END, and it must pass:
  npm run lint:types && npm run build && npm test 2>&1 | grep -E "^# (tests|pass|fail)|not ok"
Fix a failure, then re-run only that check. Never `sleep`. Skip test:rules / test:e2e.
RULES: edit files as they are now · npm only · delete bun.lock if it's the only failure ·
never change existing tests' numbers · never raise quality-baseline.json · AGENTS.md: every
report filters with isPostable() and sums with lineAmount(); show money with
formatCurrency(cents), never /100.


R1. Dates for every report: src/components/reporting/Reports.tsx already has a period picker
    (year / quarter / month, "timeframe"). Turn it into { startDate, endDate } in one pure
    function getReportPeriod(timeframe, year, quarter, month, fiscalYearStartMonth) in
    src/lib/fiscalCalendar.ts (fiscal-aware, reuse getFiscalYearBounds). Pass startDate,
    endDate and asOfDate (= endDate) in `standardProps` (Reports.tsx ~line 303) to every
    report. Reports that already accept startDate/endDate (SalesByItem, JournalSheet,
    Customer/Vendor summaries, Transactions by Customer/Vendor, Tax liability) use them.
R2. Compare to: none / previous period / same period last year (N-01, N-02). New pure
    function getComparePeriod(startDate, endDate, timeframe, mode) in fiscalCalendar.ts,
    calendar-aware: month → previous month, quarter → previous quarter, year → previous
    fiscal year, "last year" → same dates one year earlier. Don't use getPrevPeriod for this:
    it counts days, so the month before March comes out as Jan 29–Feb 28. Pass
    compareStartDate / compareEndDate in standardProps. P&L and Balance Sheet: when compare
    is on, add "Previous" and "Change" columns (amount and %), computed with the same
    functions they already use (computeProfitAndLoss / computeBalanceSheet in
    src/server/reports/computeReports.ts).
R3. Permalink (N-11, I-17): keep report tab, year, timeframe, quarter/month and compare in
    the URL query (e.g. ?report=pnl&y=2026&t=quarter&q=2&cmp=prev). Opening that link
    restores them.
R4. Print / PDF (N-06, I-18): a "Print / Save as PDF" button → window.print(), plus print CSS
    that hides the sidebar, navigation and buttons and prints the report title + period.
R5. Generator: extend scripts/scaffold.js with `report <Name>` that creates
    src/server/reports/<name>.ts (pure function stub), src/components/reporting/<Name>View.tsx
    (PartyReportLayout skeleton that calls it), src/tests/<name>-report.test.ts (a small
    passing test of the stub), and prints the 2 lines to add to REPORT_COMPONENTS and
    REPORT_TABS_REGISTRY. Add "scaffold:report": "node scripts/scaffold.js report" to package.json.
R6. Tests: getReportPeriod and getComparePeriod (month, quarter, year, last year, a fiscal
    year starting in April, February in a leap year); URL → state → URL round trip; P&L
    "Previous" numbers on a fixture spanning two years.
REPORT: the final check, then per part "done" or what's left.
```

**How to use it:** paste only the K3 box. When GitHub shows ✔ for it, you can paste PROMPT R
straight away without checking with me first. Come to me when it's ✖, or after R.

**Build mode** (decided 2026-09-24): type check, tests, build, rules and E2E block. ESLint
doesn't until launch.

**BEFORE LAUNCH (not now):** remove `continue-on-error` from the ESLint step and fix the
warnings: shared typed mock in `src/tests/helpers/mockFirestore.ts` for
`payment-atomicity` / `reconcile-endpoint` tests; `any` in `auditFormat.ts`, `server.ts`
writeAuditLog, `handleReconcile`. Then protect `main` (L-67).

**Not for your AI — for you (GitHub website):** the open dependency PRs — merge #25 (25 small
updates) once its CI is green; close #2 (`@types/node` 26 doesn't match Node 24); leave #3
(express) and #4 (plaid) for later. And protect `main` (L-67).

---

# EXACT TASK CARDS — what to do, file by file

Every card says **why**, **where** (file:line, checked against `origin/main` @ `2ae1baf`),
the **exact change**, and **done when** (a command and what it must print). Paste the
wrapper once, then 1–5 cards under it. Smaller prompts = fewer mistakes.

```
WRAPPER — paste at the top of every prompt
- FIRST: git pull origin main. Edit the files as they are now; never paste whole files
  from memory or an earlier conversation.
- npm only (never bun). Follow AGENTS.md: money through isPostable() / lineAmount() /
  documentMath; accounts via resolveAccountRole(); top-level collections + workspaceId.
- Never change a test's inputs or expected numbers. Never raise quality-baseline.json,
  --max-warnings or e2e/a11y-baseline.json.
- Do ONLY the cards below. `git diff --stat` must list only the files the cards name.
- Before pushing, run and paste the result of each:
  npm ci · npm run lint:types · npm run lint:eslint · npm test · npm run build ·
  npm run test:rules · npm run test:e2e
```

*This finished (✔ DONE) section was moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

*This finished (✔ DONE) section was moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

## Batch 2 — dates (now Prompt L Part 3, with updated line numbers)

`toISOString().slice(0,10)` is the UTC date: in the evening in the Americas it is already
"tomorrow". Browser code: use `getLocalDateISO()` from `src/lib/utils.ts` (it reads the
workspace timezone). Server code: load the workspace and use
`formatTzDate(new Date(), workspace.timezone)` from the same file.

**CARD 2.1 — Default dates on money documents (these change what gets posted)**
- ✔ done in 5119ad2: `Sales.tsx:105`, `TransferModal.tsx:46`, `PayrollView.tsx:48` (switch them to `getLocalDateISO` in CARD 6.3)
- `src/server/routes/paymentRoutes.ts:17` — payment date default (server)
- `src/server/routes/documentRoutes.ts:71` — document date (server)
- `src/server/services/pdfService.ts:13` — date printed on PDFs when missing (server)
- `src/server/reports/partyReports.ts:29` and `:109` — default report end date
- Done when: `grep -rnE "toISOString\(\)\.(slice\(0, ?10\)|split\('T'\)\[0\]|substring\(0, ?10\))"`
  no longer lists these files; add one test with `TZ=America/Los_Angeles` at 20:00 local that
  expects today's local date.

**CARD 2.2 — Parsing and helpers**
- `src/components/ledger/StatementImporter.tsx:199` and `src/lib/camt053Parser.ts:24` —
  imported bank dates must keep the date printed on the statement (parse `YYYY-MM-DD` as
  text; never go through `new Date(...).toISOString()`).
- `src/hooks/useLedgerData.ts:278`, `src/lib/trialManager.ts:11`,
  `src/lib/algorithms/expense-velocity.ts:92`, `src/lib/excelExport.ts:71` → `getLocalDateISO(d)`.
- Leave `src/lib/utils.ts:417` (it's the fallback inside `formatTzDate`).

**CARD 2.3 — Export file names (cosmetic, 9 files)**
`ForensicAuditor.tsx:105`, `QueryView.tsx:144`, `AuditTrailView.tsx:117`,
`MonthEndCloseView.tsx:253`, `PivotSheet.tsx:386`, `CustomerBalanceSummaryView.tsx:61`,
`VendorBalanceSummaryView.tsx:61`, `TransactionsByCustomerView.tsx:86`,
`TransactionsByVendorView.tsx:86` → `getLocalDateISO()` in the file name.
- Done when (after 2.1–2.3): `npm run ratchet:update` lowers `utcDateCount`.

## Batch 3 — small safety items (3.1–3.3 now Prompt L Part 4; 3.4 is for you on GitHub)

**CARD 3.1 — Server logging (L-12, L-13)**
- Create `src/server/utils/logger.ts` exporting `logger.info / warn / error(message, fields)`
  that prints one JSON line (`{ level, time, msg, ...fields }`).
- Replace the 8 `console.log` in `server.ts` (lines 880, 932, 936, 4526, 4543, 4558, 4568,
  4575) with `logger.info(...)`, keeping the same text as `msg` and ids as fields.
- Done when: `grep -c "console.log(" server.ts` → 0; ratchet `consoleLog` goes to 0.

**CARD 3.2 — Timers without cleanup (AD-01, AD-02)**
Check each `setTimeout` inside a `useEffect`; if the effect doesn't `return () => clearTimeout(t)`,
switch to the existing `useTimeout` hook (already used 24 times):
`platform/ConnectionBanner.tsx:19`, `platform/ApiHub.tsx:310`,
`platform/SystemCommandCenter.tsx:368`, `ledger/MagicEntry.tsx:33`,
`system/HealthCheckModal.tsx:34` and `:37`, `forensics/LedgerAutoAuditor.tsx:14`.
(The `await new Promise(r => setTimeout(r, …))` delays and `PdfPreviewModal.tsx:58` are fine.)
- Done when: no `setTimeout` in a `useEffect` without cleanup; add an ESLint
  `no-restricted-syntax` rule or a guard test that flags it (AD-02).

**CARD 3.3 — Time-zone test run in CI (L-05)**
- Where: `.github/workflows/ci.yml`, after the "Run Accounting & Security Test Suites" step.
- Add:
  ```yaml
      - name: Unit tests in two other time zones
        run: |
          TZ=Pacific/Auckland npm test
          TZ=America/Los_Angeles npm test
  ```
- Done when: both runs pass on GitHub.

**CARD 3.4 — Dependency updates (L-06)** — 4 open dependabot PRs
- #25 "bump the all group … 25 updates" — merge after CI is green on it.
- #2 `@types/node` 22 → 26 — close: types should match the Node you run (24).
- #3 `express` major and #4 `plaid` 42 → 47 — breaking; leave until a feature needs them.

## Batch 4 — tax edge cases (AE-04, AF-03, AF-04)

**CARD 4.1 — Tie-out fixture (AF-04)**: in `src/tests/document-math-tax.test.ts` add one
invoice with discount + retainage + tax-exclusive + EUR at 1.1; assert that
`calculateDocumentTax` (posting side) equals the Sales Tax report
(`computeTaxLiability`) and that the posted lines balance.

**CARD 4.2 — Decide `depositCents` (AF-03)** — your decision: is a deposit subtracted
before tax (it reduces the taxable amount) or after (it's a payment)? Normal practice: a
deposit is a **payment in advance**, so tax is on the full amount and the deposit reduces
the amount due only. Put that rule in `src/lib/documentMath.ts` with a comment and a test.

**CARD 4.3 — Recompute old tax (AE-04)**: `scripts/recompute-document-tax.ts`, run by hand:
lists every posted invoice/bill whose stored tax ≠ `calculateDocumentTax(doc)`, prints them,
changes nothing unless run with `--apply` (which posts an adjusting entry through
`LedgerPostService`, never edits the old entry). Dry-run by default.

## Batch 5 — bigger items (one card per prompt)

| Card | What | Where to start | Done when |
|---|---|---|---|
| 5.1 C-14 / C-15 / AA-06 | Stop loading everything at login; load by screen and by date | move listeners from `src/hooks/useLedgerData.ts` into screens via `src/hooks/useCollection.ts`, one screen per commit; invoices/bills/payments/bankLines/auditLogs get a `dateWindow` (default: current fiscal year) | login loads only workspaces + accounts + settings; truncation banner still works |
| 5.2 C-16 | Reference data read once, not live | chartAccounts, taxRates, currencies via one-shot `getDocs` in `useCollection({ live:false })` | fewer listeners in `useLedgerData.ts` |
| 5.3 C-17 | Firestore read counter in dev | wrap `onSnapshot` / `getDocs` in `useCollection` and count `docs.length`; show it in the dev status bar | number visible in dev, hidden in production |
| 5.4 C-20 | Load test | script that seeds 200k transactions into the emulator; record time-to-dashboard and reads | numbers written to `docs/perf.md` |
| 5.5 L-07 | Backup can really be restored | test: export a seeded workspace (`/api/v1/workspaces/:id/export`), restore into a new one (`/:id/restore`), compare trial balances | test in CI passes |
| 5.6 L-18 | Hebrew | `useUIStore.language` exists and registry labels have `he` — decide: finish (wrap remaining text) or remove the toggle | one clear state, no half-translated screens |

Prompt K (below, in NOW) is already written this way for the next features.

---

# FILE MAP — which files each kind of change touches

Paste the matching recipe into any prompt. It tells the AI exactly where to work, which
existing helpers to reuse, and which guard test will catch a mistake. All paths checked
against `origin/main` @ `4c712ee`.

## The files everything depends on

| File | Lines | What it's for | Rule |
|---|---|---|---|
| `src/types.ts` | 1,121 | every data type | single source of truth; new fields optional |
| `src/schemas.ts` | 504 | zod schemas, checked on the server | every new field goes here too |
| `src/constants/collections.ts` | 42 | `WORKSPACE_SCOPED_COLLECTIONS` | a new collection must be listed |
| `firestore.rules` | 526 | security rules | one `match` block per collection |
| `firestore.indexes.json` | 146 | query indexes | one index per where + orderBy shape |
| `src/config/registry.tsx` | 390 | every screen, report, setting | nothing shows until registered |
| `src/lib/txFilters.ts` | 391 | `isPostable()`, `lineAmount()`, `isOpenInvoice/Bill` | all money sums |
| `src/lib/documentMath.ts` | 88 | tax, net, `calculateAmountDue` | the only document money math |
| `src/lib/accountUtils.ts` | 62 | `resolveAccountRole()` (incl. `fx_rounding`) | never a literal account id |
| `src/lib/utils.ts` | 420 | `formatCurrency(cents)` — takes **cents** | never divide by 100 first |
| `src/components/ui/Money.tsx` | 58 | `<Money cents>` | preferred money display |
| `src/lib/fiscalCalendar.ts` | 143 | `getFiscalYearBounds` | default date ranges |
| `src/services/LedgerPostService.ts` | 1,060 | the one posting path → `/api/v1/transactions/bulk` | all postings |
| `src/kernel/ledger/LedgerEngine.ts` | 280 | FX conversion + balancing | |
| `src/hooks/useEntityOperations.ts` | 274 | `addEntity` / `updateEntity` (documents post through LedgerPostService) | use for CRUD |
| `src/hooks/useCollection.ts` | 147 | per-screen data loading | new screens load their own data |
| `src/hooks/useLedgerData.ts` | 598 | listeners loaded at login | don't add more; use `useCollection` |
| `src/hooks/useCurrentRole.ts` | — | role for hiding UI | pair with server/rules checks |
| `src/server/db/firestore.ts` | — | `validateWorkspaceMember` | every server route |
| `server.ts` | ~4,720 | server entry; routers mounted ~lines 4490–4521 | no new routes here (lint rule) |

## Recipes

**Add a report**
1. `src/components/reporting/<Name>View.tsx` on `PartyReportLayout.tsx` (later: the report shell).
2. Money: ledger lines → `isPostable` + `lineAmount`; documents → `calculateAmountDue`; show with `formatCurrency(cents)` / `<Money>`.
3. Register in `src/config/registry.tsx`: `REPORT_COMPONENTS` (lazy import) + `REPORT_TABS_REGISTRY` (id, en + he label, componentName, icon).
4. Test with a fixture in `src/tests/<name>-report.test.ts`. Screen mounting and accessibility are covered automatically by `e2e/view-registry-coverage.spec.ts`.
Guards: `postable-adoption-guard`, `money-format-guard`, `report-contract`, `reachability-guard`.

**Add a screen**
1. `src/components/<area>/<Name>.tsx`; loading/empty/error with `src/components/ui/EmptyState.tsx` (crashes are caught by `ViewErrorBoundary` automatically).
2. Register `VIEW_COMPONENTS` + `APP_TABS` (settings: `SETTINGS_COMPONENTS` + `SETTINGS_TABS_REGISTRY`).
3. Hide actions by role with `useCurrentRole` / `src/components/ui/RequireRole.tsx` — and enforce the same on the server/rules.
4. Add the view to `e2e/a11y-baseline.json`.

**Add a new kind of record (collection) — the 7 places**
Missing one of these caused the customers lockout and the missing-index bug.
1. `src/types.ts` — interface.
2. `src/schemas.ts` — zod schema, `.strict()`.
3. `src/constants/collections.ts` — add to `WORKSPACE_SCOPED_COLLECTIONS`.
4. `firestore.rules` — read: member · create/update: `canWrite` + `isValidId` + `affectedKeys([...schema keys])` · delete: draft only.
5. `firestore.indexes.json` — every query shape.
6. Loading: `useCollection` inside the screen (only if truly global: `useLedgerData.ts` — the rules-coverage guard checks both lists match).
7. `src/tests/rules/firestore.rules.test.ts` — add it to the collection table (owner can, viewer can't, other workspace can't).
Always top-level with `workspaceId`, never a subcollection.
Guards: `rules-coverage-guard`, `index-guard`, `schema-drift`, `validation-guard`.

**Add a field to an existing record**
`src/types.ts` (optional) → `src/schemas.ts` → that collection's `affectedKeys([...])` in `firestore.rules` → the form (`InvoiceModal.tsx`, `BillModal.tsx`, …) → `schema-drift` test.

**Add a server endpoint**
1. `src/server/routes/<area>Routes.ts` (`express.Router()`), body validated with zod (the `validation-guard` fails otherwise).
2. Login + `validateWorkspaceMember` + role check.
3. Mount in `server.ts` next to the others (~4490–4521).
4. Browser `fetch('/api/v1/…')` — the `route-contract` test fails if there's no matching route.
5. Money changes go through the ledger (transactions bulk), never by writing balances.

**Add an AI task**
1. `src/server/routes/aiRoutes.ts` — add to `AiTaskEnum` and `TASK_WEIGHTS`.
2. `src/server/services/aiBackendService.ts` — a `case` using `responseMimeType: 'application/json'` + `responseSchema`; on failure **throw**, never a made-up answer.
3. `src/services/aiService.ts` — the browser call. The task-list test fails if the lists differ.
4. Send field names and the user's words — never transaction descriptions or vendor names as instructions.

**Add a calculation (AGENTS.md pattern)**
`src/lib/algorithms/<name>.ts` implementing `AlgorithmDefinition` (`src/lib/algorithms/types.ts`) → register in `FINANCIAL_ALGORITHMS` (`src/lib/algorithms/index.ts`, 52 already) → `src/components/platform/ToolSandbox.tsx` builds the screen. No UI work.

**Post money**
Lines: debits positive, credits negative, sum 0 → `LedgerPostService` → `/api/v1/transactions/bulk`. Accounts via `resolveAccountRole`. Period lock is checked by `verifyLockDate` and the rules. FX via `LedgerEngine`.

**Show money**
`formatCurrency(cents)` or `<Money cents={…}/>`. Never `/100` in the UI (`(cents/100).toFixed(2)` only inside CSV text).

## Files per shortcut

| # | Shortcut | Build on (existing files) | Create | Register / guard |
|---|---|---|---|---|
| 1 | Customer/vendor mirrors | `sales/Sales.tsx`, `purchases/Purchases.tsx`, `sales/CustomerDetailView.tsx`, `purchases/VendorDetailView.tsx`, `sales/CustomerModal.tsx`, `purchases/VendorModal.tsx`, `reporting/PartyAgingReportView.tsx` (already shared), `src/config/partySides.ts`, `src/lib/creditNoteEngine.ts` | `common/PartyListView.tsx`, props `side` | `party-actions.test.ts` must stay green |
| 2 | Document engine | `src/lib/documentMath.ts`, `src/server/routes/documentRoutes.ts` (108, if/else chain), `src/server/services/pdfService.ts`, `sales/InvoiceModal.tsx` (629), `purchases/BillModal.tsx` (442), `sales/EstimatesView.tsx`, `purchases/PurchaseOrdersView.tsx`, `finance/CreditNotesView.tsx`, `ui/PdfPreviewModal.tsx`, `LedgerPostService.ts` | `src/config/documents.ts` (`defineDocument`), `common/DocumentEditor.tsx` | documentRoutes becomes a lookup by type |
| 3 | Entity framework | `src/lib/entityFramework.ts` (61, used by registry), `schemas.ts`, `collections.ts`, `common/SchemaForm.tsx`, `ui/TanStackDataGrid.tsx` | `scripts/gen-firestore.ts` — writes rules + index blocks between marker comments | test: regenerating gives no diff |
| 4 | Report engine | `reporting/PartyReportLayout.tsx` (166), the 4 new reports, `src/server/reports/computeReports.ts`, `src/lib/reportGenerators.ts` (370), `src/lib/excelExport.ts`, `ledger/PivotSheet.tsx`, `src/lib/TransactionQueryEngine.ts` (638); **18 screens each hand-build a CSV export** (search `text/csv`) | `src/lib/reports/defineReport.ts`, one `ReportShell` (dates, compare, export, print, permalink), one shared CSV helper | `REPORT_TABS_REGISTRY` |
| 5 | Event bus | `LedgerPostService.ts`, `useEntityOperations.ts`; audit-log writes in `server.ts`, `src/server/routes/transactionRoutes.ts`, `src/hooks/useLedgerData.ts`, `src/hooks/useTransactionActions.ts`; `src/stores/useNotificationStore.ts` (130); `src/server/services/emailService.ts` | `src/server/events/bus.ts` + subscribers (audit, notifications, webhooks, email) | one audit subscriber replaces the hand-written writes |
| 6 | Data hook | `src/hooks/useCollection.ts` (used by `admin/AuditLogViewer.tsx`), `src/hooks/useLedgerData.ts` (598) | — | one screen per commit; keep truncation flags |
| 7 | Forms | `common/Field.tsx`, `common/CommandForm.tsx` (used by `platform/ApiHubSandbox.tsx`) | — | one form per case: a command's schema, never a second hand-rolled field list |
| 8 | Registry tests | `e2e/view-registry-coverage.spec.ts`, `e2e/a11y-baseline.json` | a `help` field on registry entries | lower the baseline as screens are fixed |
| 10 | Ratchet | `scripts/quality-metrics.ts`, `quality-baseline.json`, `src/tests/quality-ratchet.test.ts` | — | `npm run ratchet:update` after every cleanup |
| 11 | Data-health checks | `src/modules/integrity/TruthEngine.ts`, `system/DataHealthView.tsx` (316), `ledger/MonthEndCloseView.tsx` | `src/lib/checks/defineCheck.ts` + one file per check | DataHealthView lists the registry |
| 12 | Importers | `src/lib/mt940Parser.ts`, `src/lib/camt053Parser.ts`, `ledger/StatementImporter.tsx` (667), `src/lib/ofx-exporter.ts` | `src/lib/importers/defineImporter.ts` | one wizard for every format |
| 13 | Money display | `src/lib/utils.ts` `formatCurrency`, `ui/Money.tsx`, `money-format-guard.test.ts` | — | banned: `formatCurrency(x / 100)` |
| 14 | Algorithms | `src/lib/algorithms/*` (52 registered), `platform/ToolSandbox.tsx` | one file per algorithm | `FINANCIAL_ALGORITHMS` |
| 15 | AI-built tools | `aiRoutes.ts`, `aiBackendService.ts`, `src/lib/rulesEngine.ts` (`dryRunRules`), `platform/settings/RulesSettings.tsx`, `AutoRuleSchema` in `schemas.ts` | per new kind: schema + server check + dry run | task-list test |

(Component paths above are under `src/components/`.)

---

# LEDGERFLOW — THE SHORT WAY

**723 open items → 14 build-once shortcuts + 179 individual items.**
Every number below was produced by a script run against `origin/main` @ `936add6`.

```
 418  absorbed by 13 build-once shortcuts   (each item becomes ~20–80 lines of config)
  71  removed — delete unused code, or decide not to build
  55  duplicates — the same work listed twice across sweeps
 179  remain individual — and most get cheaper once the shortcuts exist
```

## The idea in one paragraph

`AGENTS.md` already describes the right pattern for **algorithms**: write the math once,
register it in `FINANCIAL_ALGORITHMS`, and `ToolSandbox` generates the UI automatically.
That is why algorithms are cheap to add here. Nothing else in the codebase works that way.
Every entity, document, report, check, importer and notification is hand-built across 5–8
files, which is why each one costs a week and why the same bugs keep coming back
(customers lockout, missing index, orphaned modules). **Apply the pattern AGENTS.md
already uses for algorithms to everything else.** Then new capability costs config, not
code — and the bug classes disappear because nobody hand-writes the wiring any more.

## What the code shows (measured)

**Re-measured 22 Oct** (strategy audit `audit/STRATEGY_AND_SPEED_AUDIT_2026-10-22.md` §5, then AI #1): several numbers below had
gone stale; the corrected ones say how they were measured. Method for the pairs: non-blank trimmed lines after swapping
Purchases/Vendor/Bill/AP/payable for Sales/Customer/Invoice/AR/receivable; *ordered* = Python
`difflib.SequenceMatcher(autojunk=False).ratio()`, *distinct* = shared distinct lines / all distinct lines. **Rule from now
on: a refactor justified by a similarity or size number includes the command that produced it.**

| Finding | Number |
|---|---|
| `Sales.tsx` vs `Purchases.tsx` | ~~61% identical~~ → **21% ordered / 14% distinct** (774 vs 533 lines): not a strong case any more |
| `ARAgingReportView` vs `APAgingReportView` | ~~70% identical~~ → **already collapsed**: both are 5-line wrappers of one aging view |
| `CustomerDetailView` vs `VendorDetailView` | **84% ordered / 63% distinct** (190 vs 188 lines) — the strongest remaining mirror |
| `InvoiceModal` + `BillModal` + `JournalEntryModal` + `TransactionEditModal` | **2,530 lines** (799 + 727 + 763 + 241), four separate line-item editors; InvoiceModal vs BillModal **38% ordered** |
| 6 financial statement views | **3,438 lines**; every report builds its own table and export |
| `documentRoutes.ts` | an `if (type === 'invoice') … else if …` chain, not a lookup |
| Audit-log writes | **13 hand-written** across 8 files; no event bus exists |
| `useLedgerData.ts` | **24 listeners** in one hook, loaded on login for every view |
| `src/components/platform/` | ~~10,945~~ → **16,293 lines** — now *bigger* than the accounting core (`ledger/`, 14,562); `reporting/` is 18,109 |
| `SystemCommandCenter.tsx` | ~~1,783~~ → **380 lines**, still names `simulatedQueries` / `simulatedLogs` (4 places) |
| `eslint-plugin-react` | ~~not installed~~ → **installed** (`package.json`); array-index keys are at 0 |
| Built, not on a screen (22 Oct) | `PartyDetailView.tsx`, `config/partySides.ts` (the start of shortcut 1), `lib/entityFramework.ts`, `lib/taxRateDefaults.ts` are reachable **only through unused imports** in `Sales.tsx` and `registry.tsx` (the last 5 unused-import warnings). Wire them into a screen or delete them; then remove the imports |

The sales/purchases mirroring matters most: **every feature on one side has to be built
twice.** Credit notes and vendor credits, customer and vendor balance summaries,
transactions by customer and by vendor, sales and purchases by item — they're all pairs.

---

# STEP 0 — PREREQUISITES (do these before any shortcut)

**0a. The CI fix from the last answer.** Every shortcut below is a refactor. A refactor
without CI running is how the customers-lockout class of bug ships. Finish the four
lockfile steps first.

**0b. THE RATCHET — this is how "over time everything gets better".**

One test, one baseline file. Each commit may keep or improve every quality number, never
worsen it. You don't schedule a big cleanup; the numbers only go down, a little at a time,
whenever the AI touches a file.

```
Build a quality ratchet.

1. scripts/quality-metrics.ts — computes and prints a JSON object:
     anyCount            occurrences of `: any` / `as any` / `<any>` in src + server.ts
     utcDateCount        toISOString().slice(0,10) / .split('T')[0] outside tests
     arrayIndexKeys      key={i} | key={idx} | key={index} in src/components
     blankNoOpener       target="_blank" without rel noopener
     consoleLog          console.log in server code
     serverTsLines       wc -l server.ts
     filesOver800        source files over 800 lines
     orphanFiles         result of the reachability walk
     suppressionCount    eslint-disable / @ts-ignore / @ts-expect-error markers (renamed from eslintWarnings, 22 Oct)
     untestedViews       registered views not covered by the registry smoke test
2. quality-baseline.json — commit the current values.
3. src/tests/quality-ratchet.test.ts — runs the metrics and FAILS if any value is
   greater than its baseline. Print exactly which metric got worse and by how much.
4. npm script `ratchet:update` — rewrites the baseline only for metrics that went DOWN.
   It must never raise a baseline.
5. Install eslint-plugin-react and enable react/no-array-index-key and
   react/jsx-no-target-blank (the latter has an autofix — run `eslint --fix` once,
   that closes B-09 immediately). Enable eslint `max-lines` at 800 as a warning.
6. Add the ratchet test to CI.

From then on the AI's standing instruction is: "leave every file you touch with fewer
violations than you found it, then run ratchet:update". The 57 items in shortcut 10
below get done that way, gradually, instead of as a project.
```

**0c. RESTORE THE AI ENDPOINT — every AI feature is currently broken (found 2026-09-22).**

Commit `ca8b675` (2026-09-16, "feat: add document generation and MFA enrollment")
deleted the `POST /api/ai/process` handler from `server.ts` (191 lines: auth, workspace
check, PII scrubbing, credit charging) **and** the whole `src/services/aiBackendService.ts`
(533 lines, 9 tasks). Nothing replaced them. The browser still calls `/api/ai/process`
from `aiService.ts:20` and `Copilot.tsx:123`, so Copilot, receipt scan, statement import,
Magic Entry, the AI blueprint and the AI command center all get an error and fall back.
No test caught it because `e2e/smoke.spec.ts:80` **mocks** that URL.

A scan of all 86 API paths the browser calls against all server routes found this is the
only real missing endpoint.

```
PROMPT 0c — Restore the AI endpoint and stop this class of bug.

1. Restore src/services/aiBackendService.ts from commit ca8b675^ :
     git show ca8b675^:src/services/aiBackendService.ts > src/services/aiBackendService.ts
   Move it to src/server/services/ if that is where server-only code lives now.
2. Restore the POST /api/ai/process handler from ca8b675^:server.ts (around line 1031)
   — but as a router file src/server/routes/aiRoutes.ts mounted in server.ts, not back
   into server.ts. Keep every check it had: authenticate, authorizeWorkspace, credit
   balance check, SecurityService.scrubPII on chat input, credit charging via
   FieldValue.increment. Validate the body with zod (task must be one of the 9 known
   task names; unknown task → 400).
3. Add src/tests/route-contract.test.ts: collect every '/api/...' string used in src
   (outside src/server) and fail if any has no matching server route (mount prefix +
   router path, :params as wildcards, array paths expanded). Allow-list only strings
   that are display text, with a comment saying why.
4. In e2e/smoke.spec.ts keep the mock if you need it for speed, but add one test that
   calls /api/ai/process WITHOUT the mock and expects 401 (unauthenticated), not 404.
5. Run tsc, the full test suite, and the reachability guard.
```

---

# THE 14 SHORTCUTS

Each one lists what already exists to build on, what to build, and which backlog items
it closes. Item IDs refer to the tracker further down this file.

## 1 · Collapse the customer/vendor mirrors — closes 13, deletes ~900 lines

**Build on:** `Sales.tsx`, `Purchases.tsx`, `CustomerDetailView`, `VendorDetailView`,
AR/AP aging views, `creditNoteEngine.ts` (`applyCreditNoteToInvoice` /
`applyVendorCreditToBill` are already mirrored functions).

**Build:** a `PartySide` config — `{ side: 'customer' | 'vendor', party collection,
document collection, credit collection, control account role, labels }` — and one
component per screen that takes it: `PartyListView`, `PartyDetailView`, `AgingReportView`,
`PartyModal`. Delete the duplicated half of each pair.

**Closes:** BA-02 · BA-10 · BA-11 · BA-12 · BA-13 · K-09 · K-10 · E-11 · E-12 · H-05 ·
H-06 · H-09 · H-10. **And every future paired item costs half** — J-01/02, J-04/05,
J-07/08, CB-01/02, CB-10/11, CB-12/13.

**Risk:** low. Pure refactor, no data change. Do it first among the shortcuts.

## 2 · One document engine — closes 39

**Build on:** `documentMath.ts` (the math is already shared), `documentRoutes.ts`,
`pdfService.ts`, `InvoiceModal`/`BillModal`, the numbering-series allocator,
`LedgerPostService`.

**Build:** `defineDocument({ type, collection, side, lineShape, statuses, numberingPrefix,
posts: postingFn | null, convertsTo: [...] })` in a registry, one `DocumentEditor`, one
server router built from the registry (replacing the `if/else` chain with a lookup).
Every document type then gets, for free: PDF + preview · numbering dialog · attachments ·
email with templates · per-recipient links with view tracking · watermark · page numbers ·
recurring · approval · convert-to · void-not-delete · period lock.

**Closes:** M-02 sales orders · M-03 sale receipts · M-04 manual journals · M-05 email
templates · M-09 attachments · M-12 delivery notes · M-16 requisitions · K-03 · K-04 ·
K-05 · K-07 · K-08 · CC-01 · CC-03 proposals · CC-04 · CC-05 · CA-30 · BE-03 · BE-04 ·
BE-05 · BE-08 · BE-11 · BA-07 · BA-08 · BF-06 · BF-07 · Y-16 · Y-17 · BL-05 · BL-06 ·
BL-07 · S-02 · E-08 · E-09 · E-15 · E-16 · E-17 · H-01 · H-02.

A sales order becomes ~40 lines: `defineDocument({ type:'salesOrder', side:'customer',
posts: null, convertsTo:['invoice'] })`. Today it would be ~1,500 lines across 7 files.

## 3 · Entity framework (config → type, rules, indexes, subscription, UI) — closes 73

**This one also ends a bug class.** The customers lockout, the missing `creditNotes`
index and the orphaned `creditNoteEngine` all came from hand-wiring the same five things.

**Build on:** `src/schemas.ts` (33 zod objects already), `WORKSPACE_SCOPED_COLLECTIONS`,
`TanStackDataGrid`, `RadixModal`, the rules-coverage and index guards.

**Build:** `defineEntity({ name, collection, schema: zodObject, indexes, listColumns,
permissions })`. From that one definition:
- the TypeScript type (`z.infer`) — no hand-written interface, no `any`
- the list view and the form (via shortcut 7, accessible by default)
- the `useCollection` subscription (via shortcut 6)
- the `firestore.rules` block with `affectedKeys()` taken from the schema's keys
- the `firestore.indexes.json` entries
- a rules-test row (owner can, viewer cannot, other workspace cannot)

Rules and indexes can't be generated at runtime, so generate them with
`npm run gen:firestore`, commit the output between marker comments, and add a test that
fails if regenerating produces a diff. Follow `AGENTS.md`: top-level collections scoped by
`workspaceId`, never subcollections.

**Closes:** M-01 items · M-06 exchange rates · M-07 · M-08 · M-10 · M-11 · M-13 · M-14 ·
M-20 · K-02 · K-12 · K-14 · K-15 · K-21 · K-29 · K-33 · CC-06..CC-11 · CG-01..CG-04 ·
CG-06 · CD-06 · CD-07 · CF-01 · CF-02 · CF-04..CF-08 · CE-01 · CE-08 · V-02 · V-03 · V-05 ·
Y-21..Y-28 · Y-30 · Y-31 · Y-34 · Y-35 · BB-01..BB-09 · BA-05 · BA-06 · BF-01..BF-03 ·
BF-09 · CA-28 · CA-29 · E-18 · A-14 · A-15 · BM-06 — **73 items**.

## 4 · Report engine + one shell — closes 89 (the biggest)

**Build on:** `computeReports.ts`, `reportGenerators.ts`, `documentMath.ts`,
`PivotSheet.tsx` (754 lines, already a generic pivot), `TransactionQueryEngine.ts`,
`src/lib/exportUtils`, `pdfService`.

**Build:** the shell once — date presets (fiscal-aware), cash/accrual, compare previous
period / previous year, monthly columns, % of total, variance, column chooser, permalink,
drill-down, PDF, Excel, print. Then `defineReport({ id, source: 'ledger' | 'documents',
groupBy, measures, filters })`. Most missing reports are a group-by over data you already
have: "transactions by customer / vendor / reference", "customer / vendor balance
summary", "sales / purchases by item" are the same query with a different `groupBy`.
Dashboard widgets are the same reports rendered small.

Move the 6 existing statement views (3,438 lines) onto it — expect each to shrink to
~100 lines plus its `defineReport`.

**Closes:** F-22 · N-01..N-12 · J-01..J-14 · CB-01..CB-29 · O-04..O-08 · BC-01..BC-11 ·
BD-01 · BD-04..BD-06 · BD-08 · BD-10 · BJ-01 · BJ-02 · BK-07..BK-10 · I-17 · I-18 · D-01 ·
D-08 · F-13 — **89 items**.

## 5 · Event bus — closes 32

**Build on:** `LedgerPostService` (single posting path), the document engine (2), the
entity framework (3), the 13 hand-written audit writes, `useNotificationStore`,
`emailService`, the existing webhook code.

**Build:** every write emits one typed event (`invoice.sent`, `payment.received`,
`bank.feed.disconnected` …). Subscribers: audit log · notifications · webhooks (with
delivery log) · email triggers · activity feed. A notification type becomes one row:
`{ event, audience, channels, template }`. Replace the 13 hand-written audit writes with
one subscriber — that removes a whole category of "forgot to audit" bugs.

**Closes:** S-01..S-20 (all notifications) · K-25 · K-26 dunning · K-32 · K-37 webhook
delivery · BE-01 reminders · BE-02 · BE-06 · BG-01 · BG-04 · CC-16 · BL-01..BL-03.

## 6 · One per-view data hook — closes 13

**Build on:** `useLedgerData.ts`, the truncation flags you already built.

**Build:** `useCollection(name, { where, dateWindow, limit, live })` returning
`{ data, loading, error, truncated }`. Views ask for what they need when they mount,
instead of 24 listeners loading everything at login. Migrate one view at a time; keep
Zustand for derived state.

**Closes:** C-14 · C-15 · C-16 · C-17 · C-20 · AA-06 · I-01..I-05 · D-04 · D-05. Also
the biggest single cut to your Firestore bill.

## 7 · One accessible Field/Form layer — closes 16

**Build on:** Radix `Label` (installed), zod schemas.

**Build:** `<Field label error>` that always wires `htmlFor`, and `<SchemaForm schema>`
that renders fields from a zod object. Shortcuts 2 and 3 use it, so every form they
generate is accessible from the start. The ~400 accessibility warnings then go down as
screens move onto it, without a separate accessibility project.

**Closes:** E-02..E-07 · E-10 · E-13 · E-14 · E-19..E-21 · I-07 · I-08 · I-11 · I-12.

## 8 · Test and document at the registry, not per component — closes 39

**Build on:** `e2e/view-registry-coverage.spec.ts` (89 lines — it already loops over the
registry), `src/config/registry.tsx`.

**Build:** extend that one spec to, for every registered view × every role: mount it,
assert no console errors, run axe (add `@axe-core/playwright`), and check the
loading/empty states. Add a `help` field to each registry entry and generate the in-app
docs page and contextual help from it. **One test file covers 74 views**, instead of
writing 26 component tests. Keep deep unit tests for money code only.

**Closes:** H-03 · H-04 · H-07 · H-08 · H-11..H-30 · E-22..E-30 · BO-01 · BO-02 ·
BO-07 · L-20 · BP-04 · BP-05.

## 9 · Delete, demote, or decide not to build — removes 71 ⚠ needs your decision

Every screen you delete also removes its share of accessibility work, missing states,
tests, `any` and oversized-file items. Two candidates:

- `SystemCommandCenter.tsx` (1,783 lines) runs on simulated data.
- `ApiHub.tsx` (3,149 lines, the second-largest file) has 6 tabs; key management and docs
  are the parts a customer uses.

Consider putting these, plus `IntelligenceCenter`, `DiagnosticConsole`, `AICustomBlueprint`
and `AICommandCenter`, behind a `developer` feature flag. That takes them out of the
product surface without losing them.

**Decide not to build** (listed in the tracker as open; I recommend dropping them):
industry verticals BI-01..BI-16 · e-invoicing for markets you don't sell into T-09..T-15 ·
SSO/SCIM/IP allowlist P-01..P-03 until a customer asks in writing · warehouses M-15 ·
query language / formula engine / E2E encryption CD-03..CD-05 · commerce features
CA-21..CA-24, CG-09..CG-12 · investment tracking CE-02..CE-05 · extra bank aggregators
Y-05..Y-07 (keep one) · SMS BA-14 · integrations Z-23..Z-27 until asked · i18n L-18
(remove the toggle: 15 minutes, versus extracting 150 components).

## 10 · Mechanical cleanup via the ratchet — closes 57, gradually

61 array-index keys · 30 UTC dates · `any` in ~16 files · 14 oversized files ·
`server.ts` size · `console.log` · missing `noopener`. **Do not schedule these.** With the
ratchet (step 0b) in place, each commit that touches a file cleans it up and lowers the
baseline. Closes G-01..G-14 · A-16/17/20/21/23 · B-09 · F-01 · F-04..F-21 · D-03..D-25 ·
L-13 · AD-01 · AD-02 · AG-05.

## 11 · Data-health rule registry — closes 19

**Build on:** `TruthEngine`, `DataHealthView`, `computeBalanceSheet`'s orphan detection.

**Build:** `defineCheck({ id, severity, query, explain, fix })`. Each check is one entry.
The period-close checklist is simply "run these checks, record who signed off".

**Closes:** Z-07..Z-15 · CA-06 · CA-32 · CA-33 · CA-34 (bisect — binary-search the date
the books stopped balancing) · R-01 · R-02 · R-08 · R-09 · BJ-03 · L-07.

## 12 · Import/export adapter registry — closes 11

**Build on:** `mt940Parser.ts`, `camt053Parser.ts`, the OFX code, `exportUtils`.

**Build:** `defineImporter({ format, detect, parse, mapColumns })` plus one wizard that
handles any registered format, with saved column maps, dry-run preview, per-row errors
and rollback. Each new format is then one parser file.

**Closes:** M-18 · BK-02..BK-04 · BK-11 · BK-12 · Y-01 · Y-02 · Y-18 · K-36 · CA-11.

## 13 · One money/number display primitive — closes 7

**Build on:** `Money.tsx` (now wired) and `formatCurrency`.

**Build:** locale-aware symbol placement, separators, accounting-style negatives
`(1,234.56)`, per-currency rounding — all inside `Money` / `formatCurrency` and nowhere
else. Also make the 3-decimal-currency storage decision here.

**Closes:** BM-01..BM-05 · BH-02 · A-03.

## 14 · Use the algorithm registry that already exists — closes 10

**Build on:** `FINANCIAL_ALGORITHMS` + `ToolSandbox` (only 5 algorithms registered today).

These are pure calculations. Per `AGENTS.md`, add each as an algorithm and the UI is
generated automatically — no view to build.

**Closes:** Q-01..Q-06 (depreciation variants, lots, tiered pricing, allocation,
variance) · P-14 cohort analysis · CA-25 seasonal budgets · CA-26 allocation % ·
V-08 WIP.

## 15 · User-built tools with an AI builder — sits on top of 3, 4, 11 and 14

**The rule that makes it safe: users and the AI create CONFIGURATION, never CODE.**
A custom report, filter, rule, check or formula is a JSON object in a fixed vocabulary.
The engines you already have (or build in shortcuts 3/4/11/14) interpret it. Nothing is
ever `eval`'d. (Verified today: the codebase has zero `eval` / `new Function` — keep it
that way.)

**The flow, for every kind of custom tool:**
```
user describes it in words
  → AI returns JSON constrained by a schema   (server.ts:3218 already uses responseSchema)
  → server validates it with zod             (reject anything outside the vocabulary)
  → dry-run preview on real data             ("this rule would have changed 34 past transactions")
  → a person confirms
  → saved per workspace, versioned, can be switched off with one click
```

**Already half-built:** `AutoRule` (10 conditions, 15 actions) · saved views
(`useSavedViewsStore`, 443 lines) · `TransactionQueryEngine` (638) · `query-builder` view ·
`AICustomBlueprint` (describe your business → AI generates a chart of accounts — the same
pattern, working for one thing) · `FINANCIAL_ALGORITHMS` + `ToolSandbox`.

**What users could build, and which engine runs it:**

| User creates | Stored as | Runs on |
|---|---|---|
| Automation rules | `AutoRule` JSON | existing rule engine — **works today** |
| Saved filters / views | saved-view JSON | existing saved views + query engine — **works today** |
| Custom reports | `defineReport` JSON | shortcut 4 |
| Custom fields | schema fragment | shortcut 3 |
| Custom checks / alerts | `defineCheck` JSON | shortcut 11 |
| Calculated columns / formulas | expression string | restricted evaluator (below) |
| Dashboard widgets | report JSON rendered small | shortcut 4 |

**Safety rules — all of them, not some:**
1. **Config only.** No user- or AI-supplied JavaScript runs, ever.
2. **Server-side zod validation** of every saved tool. Client validation is not enough.
3. **Formulas** use a small purpose-built evaluator: numbers, `+ − × ÷ ( )`, comparisons,
   and a whitelist (`SUM AVG MIN MAX IF ROUND ABS`). No variables except named fields, no
   property access, no function calls outside the whitelist, integer-cent maths via
   `documentMath`. Add a test file of escape attempts (`constructor`, `__proto__`,
   `this`, huge exponents, deep nesting) that must all be rejected. Don't reach for a
   general-purpose expression library without checking its security history — several
   have had sandbox escapes.
4. **Money invariants are enforced by the engine, not the config.** Any custom report or
   formula that sums money goes through `isPostable` / `lineAmount` / `documentMath`
   automatically — a user's config cannot switch that off (AGENTS.md rule).
5. **Custom tools read and suggest. Writes go only through existing actions** (rule
   actions → `LedgerPostService`), so period locks, permissions and audit all apply.
6. **Who can create:** owner/accountant (`canAdmin`). Everyone else can use them.
   Top-level collection scoped by `workspaceId`, rules block with `affectedKeys()`.
7. **Prompt injection:** the builder prompt gets the schema, the field names and the
   user's request — **not** raw ledger text. Transaction descriptions and vendor names are
   attacker-controlled; if examples are needed, pass them as clearly delimited data.
8. **Limits:** max tools per workspace, evaluation time limit per rule/formula, AI calls
   charged against the existing compute-credit balance.
9. **Isolation:** each custom widget/report renders inside an error boundary, so a broken
   tool shows an error card instead of breaking the page.
10. **"For the whole system" means templates you review**, not user tools running in other
    workspaces. Start workspace-only. Later, you can publish reviewed templates others can
    copy into their own workspace.

**Order:** the first slice (AI → AutoRule) can ship right after step 0c, because the rule
engine exists **and so does the dry run**: `dryRunRules()` in `src/lib/rulesEngine.ts:235`
already filters with `isPostable` and is already used by `RulesSettings.tsx`. What's
missing is only the zod schema for `AutoRule` (none in `src/schemas.ts` today) and the
"describe it" box. Reports, fields, checks and formulas follow as their shortcuts land —
each one adds a new "kind" to the same builder.

```
PROMPT D — "Describe a rule" AI builder, first slice. Do step 0c first.

1. src/schemas.ts: add AutoRuleSchema (zod) matching the AutoRule interface in
   src/types.ts exactly — every condition field and every action as an enum of the
   existing values. .strict() so unknown keys are rejected. Add a test that a valid
   rule passes and that rules with unknown actions, unknown fields, or extra keys fail.
2. Server: add task 'build-auto-rule' to the restored /api/ai/process handler.
   Prompt = the AutoRule schema + the workspace's account names/ids and category
   names + the user's sentence. Do NOT send transaction descriptions or vendor names.
   Use responseMimeType 'application/json' + responseSchema (same as server.ts
   /api/v1/brain/analyze). Parse the reply with AutoRuleSchema on the SERVER; if it
   fails, return 422 with the zod errors, never a half-valid rule. Any account id the
   AI returns must exist in the workspace's chartAccounts — otherwise 422. Charge
   credits the same way the other tasks do.
3. RulesSettings.tsx: add a "Describe a rule" text box (only for canAdmin roles).
   Send → show the returned rule in the existing rule editor, pre-filled, NOT saved.
   Run dryRunRules([rule], transactions) on it and show "would change N of your last
   90 days of transactions" with the list. Buttons: Save (as inactive), Save and
   activate, Edit, Discard.
4. Saving goes through the existing addDoc path for autoRules (workspaceId field,
   existing rules). Add createdBy: 'ai' and the original sentence so it's auditable.
   Validate with AutoRuleSchema on the client before saving too.
5. Tests: schema tests (step 1); a server test that a malicious reply (extra keys,
   unknown action, an account id from another workspace) is rejected; a test that the
   prompt builder never includes transaction descriptions.
6. No eval, no new Function, no dynamic import of user text — the rule is data only.
```

---

# MERGED DUPLICATES (55)

The same work under more than one ID. Close them together:

bulk import = K-01 = M-18 = BK-01 = Y-03 = CA-12 (+ BK-05, BK-06) · bulk action bar = K-06 =
M-17 · portal = K-27 = M-19 · scheduled reports = K-28 = M-08 · merge contacts = Y-23 =
BA-01 · JE templates = BD-09 = CA-27 · undo = I-09 = BO-08 = CD-02 · onboarding =
L-19 = BO-03 = P-09 · structured logging = L-12 = BN-01 · status page = L-17 = BO-06 ·
invalid ledger entries = CA-35 = CB-20 · rate hierarchy = V-04 = CF-03 · timesheets =
V-01 = CF-01 · deferred revenue = K-16 = J-14 = CB-16 = CA-36 · accruals = K-17 = R-05 ·
RBAC = CG-07 = CG-08 · impersonation = P-04 = CE-07 · switcher = K-34 = BD-02 ·
payment runs = K-24 = CA-31 · clearance = CA-04 = CB-24 · branding = Y-11 = Y-12 = Y-13 =
Y-33 = BA-19 = CC-02 · advances = K-18 = BE-12 = CA-09 · inventory adjustment = K-13 =
BA-04 = W-04 = W-05 · tax rules = T-01 = T-02 = CA-16 = CA-17 = CA-20 · tasks = CC-14 =
BG-03 · rule groups = K-38 = CA-13.

---

# THE 179 THAT REMAIN INDIVIDUAL

Grouped. Most get noticeably cheaper after the shortcuts exist. Payroll and fixed assets
have their core calculations done and verified, so what's left is the part users touch.

- **Money workflows (high value):** CA-01 payment reconciliation · CA-02 unreconcile ·
  CA-03 repost ledger · BA-09 quick payment · BA-15 partial unlock · K-20 undeposited
  funds · K-19 bad debt · K-30 loans · K-31 petty cash · K-22 expense claims · K-23
  requisition approvals
- **Period close:** R-03 soft close · R-04 **year-end retained-earnings roll** · R-05..R-07
  · R-10 · R-11
- **Payroll lifecycle:** U-01..U-11 (payslip PDF first — becomes a `defineDocument` once
  shortcut 2 exists)
- **Fixed-asset lifecycle:** X-01..X-09
- **Inventory:** W-01..W-03 (**W-03 COGS on sale**), W-06..W-09
- **Tax depth:** T-03..T-08
- **Multi-entity:** Z-16..Z-22
- **Banking:** Y-04 · Y-08 feed re-auth · Y-09 · Y-10 · CA-05 · CA-07 · CA-08 · CA-10 ·
  CA-14 · CA-15 · CA-18 · CA-19
- **API:** Z-01..Z-06
- **Platform & ops:** L-05 · L-06 · L-08..L-11 · L-14 · L-15 · P-05..P-08 · P-11..P-13 ·
  BN-02 · BN-03 · BP-01..BP-03 · BP-06 · BP-08 · CG-05 · CG-07 · CG-13..CG-15 · CC-13 ·
  CC-15 · CD-01 · CE-06
- **Compliance:** BJ-04..BJ-09 (BJ-05 legal hold: build it together with the purge job)
- **Other UX/features:** I-06 · I-10 · I-13..I-16 · I-19 · I-20 · K-11 · K-35 · K-39 ·
  K-40 · M-21 · BA-03 · BA-16..BA-20 · BD-03 · BD-07 · BE-07 · BE-09 · BE-10 · BE-13 ·
  BF-04 · BF-05 · BF-08 · BG-02 · BG-05..BG-07 · BL-04 · BL-08 · BO-04 · BO-05 · Y-14 ·
  Y-15 · Y-19 · Y-20 · Y-29 · Y-32 · Z-28..Z-35
- **Loose ends:** B-01 · B-05 · B-06 · C-19 · AE-04 · AF-03 · AF-04 · V-06 · V-07 · V-09

---

# ORDER

Dependencies decide the order. The cheapest and safest come first, and each step makes
the next one cheaper.

```
0a  CI fix (lockfile)                        prerequisite for everything
0b  Ratchet + eslint-plugin-react            ~half a day; then shortcut 10 runs by itself
 E  Make CI green (prompt E, top of file)    NOW — includes 3 security-rule fixes
 F  Real + safe AI endpoint (prompt F)       replaces 0c and D; closes an open-login hole
 9  Decide deletions/deferrals               an hour of decisions; shrinks everything after
 1  Collapse customer/vendor mirrors         ~2–3 days, deletes ~900 lines, low risk
 8  Registry-level smoke + axe test          ~1 day; the safety net for the refactors below
 7  Field/Form layer                         ~2 days; needed by 2 and 3
 6  useCollection data hook                  ~3–4 days incremental; needed by 3 and 4
 3  Entity framework + generated rules       ~1 week; ends the wiring-bug class
 2  Document engine                          ~1 week, on top of 3 + 7
 4  Report engine + shell                    ~1–2 weeks, on top of 6
 5  Event bus                                ~3–4 days, on top of 2 + 3
11 12 13 14                                  small, independent, any time
    then the 179 individual items — with CA-01/02/03, BA-09, BA-15, R-04, W-03 first
```

The day estimates are rough. What doesn't depend on estimates: after step 5, adding a
document type, entity, report, notification, check or import format is a registry entry,
not a feature build.

---

# FIRST PROMPTS

```
PROMPT A — Ratchet (step 0b). Do this right after the CI fix.
[use the step 0b block above verbatim]
```

```
PROMPT B — Collapse the customer/vendor mirrors (shortcut 1).

(Re-measured 22 Oct: Sales.tsx/Purchases.tsx 21%, CustomerDetailView/VendorDetailView 84%;
the aging views and CustomerModal/VendorModal are already one component each. Start with the
detail views, then InvoiceModal/BillModal at 38%; not the list screens.)

1. Create src/config/partySides.ts exporting CUSTOMER_SIDE and VENDOR_SIDE:
   { side, partyCollection: 'customers'|'vendors', documentCollection: 'invoices'|'bills',
     creditCollection: 'creditNotes'|'vendorCredits', controlAccountRole (resolve via
     resolveAccountRole — never a literal account id), labels: {party, document, credit,
     ...} }.
2. Build PartyDetailView({ side }), AgingReportView({ side }), PartyModal({ side }) and
   PartyListView({ side }) from the more complete half of each pair. Keep every behaviour
   either side currently has; where they differ, make it a field on the side config.
3. Point the registry entries and the Sales/Purchases routes at the new components with
   the right side. Delete the old duplicated files.
4. Tests: run every existing test; add one test that renders each new component with
   both sides. Money must still go through isPostable / lineAmount / documentMath.
5. One commit per pair, tsc green between each, no behaviour change.
6. Report the line count before and after.
```

```
PROMPT C — Registry-level smoke + accessibility test (shortcut 8).

Extend e2e/view-registry-coverage.spec.ts. For every entry in src/config/registry.tsx
and every role (owner, accountant, bookkeeper, viewer):
  - navigate to the view with the seeded emulator workspace
  - assert it renders without console errors
  - run @axe-core/playwright and record violations per view
  - assert the view shows a loading state, then either data or an EmptyState
Write the axe violation count per view into the ratchet baseline so it can only go down.
Do not fail the build on existing violations — fail only on NEW ones.
```

---
---

