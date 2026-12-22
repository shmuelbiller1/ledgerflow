# One text table for every language (I18N plan, owner 21 Dec)

**Owner's ask (21 Dec):** today the site's text is spread out, so adding a language means going to every
place. Instead: one table of all text, one row per text with an ID, one column per language. Every place
on the site asks for an ID and gets the column of the chosen language. Adding a language = adding one
column (translate the list).

**In place (I18N-1, AI #3):** the file format, `t()`, the per-area download, `i18n:export` /
`i18n:import`, the Hebrew ratchet (7,475 lines when the item began) and the worked example. How it
works, and how to add a row or a language: [`../I18N.md`](../I18N.md).

## Where we are (measured 21 Dec on `main`)

| What | Count |
| --- | --- |
| Source files (non-test) with Hebrew written inside them | 1,429 |
| Lines with Hebrew in `src/` | 18,808 |
| …of which already in a table (`src/lib/i18n/*`, `src/config/screenHelpHe.ts`) | 5,522 |
| Languages the code can switch to | 2 (`'en' \| 'he'` is hard-coded in the types) |

So roughly **70 % of the Hebrew still lives inside screens, server messages, PDFs and emails.** The
partial tables that exist (G-6: 12 + 10 screen bundles, report tables, onboarding tables) are a good start
and stay; they are not one table yet: each has its own file and shape, and every entry has exactly an
`en` and a `he` field, so a third language still means editing every table.

## The design

1. **One table, one column per language.** Rows have a short readable ID, not a bare number
   (`invoice.save`, not `5563`): same mechanism, but a typo can't silently show another row and a
   reviewer can see what the text is. Storage: one file per language,
   `src/locales/<lang>/<area>.json` (e.g. `en/sales.json`, `he/sales.json`). Same IDs in every language.
2. **One way to read it:** `t('invoice.save', { n: 3 })` on screens; the same function on the server for
   refusals, emails and PDFs. `{name}` places are filled from values, which are never translated
   (amounts stay formatted by the money/currency helpers, never by the table).
3. **Only the chosen language is downloaded.** The JS bundle is at its 3,300 KiB budget (see #1262 note),
   so languages are loaded per area on demand, never all at once. English stays the fallback for a
   blank cell and the guard test reports every blank cell.
4. **Spreadsheet in and out.** `npm run i18n:export` writes one CSV (ID, English, Hebrew, …, where used);
   `npm run i18n:import file.csv --lang es` loads a filled column back, refusing unknown IDs, missing
   `{placeholders}` and changed English. Adding a language = add its code to one list, import its column.
5. **Guard (ratchet, only goes down):** a test counts Hebrew (and later any non-English) text written
   directly in `src/` outside `src/locales/`; the baseline file only goes down. New text must use the table.
6. **Converter script (owner 21 Dec), part of I18N-1:** `npm run i18n:convert <folder>` moves the pairs it recognises for sure and lists the rest for a person; dry-run first. This makes the moving mostly automatic.
7. **Move existing text, don't retranslate.** A script moves each existing English/Hebrew pair into the
   table as-is, area by area, so wording does not change. Hebrew review only where the move finds a
   mismatch.
8. **Existing tables are folded in, not rewritten.** `stringTable.ts` / `screenText.ts` entries
   (`{ key, en, he }`) become rows with the same IDs; their readers become thin wrappers around `t()`
   until the last screen moves.

## Order of work (queue items I18N-1 … I18N-9)

1. **I18N-1 Foundation** — the file format, `t()` for browser and server, per-language lazy loading,
   export/import scripts, the ratchet test with today's baseline, and one small screen moved as the
   example. (AI #3)
2. **I18N-2 Fold the existing tables** (`src/lib/i18n/*`, `screenHelpHe.ts`) into the new files, same IDs,
   no wording change. (AI #3)
3. **I18N-3 … I18N-7 Move screens, ~10 files per PR**, by folder:
   AI #3 does them all (owner 21 Dec: one agent), in this order: `src/components/{sales,purchases,banking,ledger,reporting}`, then
   `src/components/{platform,planning,support,intelligence}` and the rest of `src/components`.
4. **I18N-8 Server text** — refusal words, emails, PDFs, cheques, dunning letters (`src/server`,
   `src/lib/refusalCodeWords.ts`, `paymentRefusals.ts`, `dunningLetters.ts`, `documentLanguage.ts`). (AI #3)
5. **I18N-9 Proof** — a test-only "pseudo language" column (e.g. `[[Save]]`) rendered on every main
   screen in the browser: any text without brackets is still hard-coded. Then the baseline should be 0.

## Rules for every I18N PR

- No wording change while moving (English and Hebrew identical before/after; the test compares).
- No change to how amounts, dates or currency are formatted: those stay in the money/date helpers.
- Bundle budget must not go up; if it does, the area loads lazily.
- AI #1 reviews each PR; the ratchet number in the PR body.
