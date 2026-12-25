# Recipes: the usual jobs, step by step

Each recipe names the files in the order you change them, a merged change to copy, and what turns the checks red when it is
forgotten. Read the example first: `git show <commit>`. When a step does not fit what you find in the code, the code is right:
follow it and correct this page. The background is in [`DEVELOPER_WORKFLOWS.md`](DEVELOPER_WORKFLOWS.md).

**New code goes to the final homes** ([`STRUCTURE.md`](design/STRUCTURE.md), from AI #21 Step 2): `src/areas/<area>/` (`domain/`, `reads/`, `commands/`, `server/`, `ui/`, `routes.ts`, `model.ts`, `public.ts`, `server.ts`), `src/kernel/`, `src/ui/` or `src/generated/`. The old folders are closed: in a pull request the structure guard compares the changed files with the base and refuses any source file added to an old folder (`src/tests/structure-guard.test.ts`). No old-folder count is stored in `structure-baseline.json`, so two pull requests never conflict over a number and moving or removing files needs no refresh. Until Step 3 moves a folder, edit the existing registration files (command barrels, `src/config/registry.tsx`, route mounts) in place; do not add new files to old folders.

**Renames and splits inside an old folder.** Both add a source path inside an old folder, so the pull-request guard refuses them. A person does this instead:

- **Rename inside an old folder:** do not rename in place. Move the file to its final home under the new name in the same pull request (a move is a delete in the old folder plus an add in a final home, which the guard allows), or keep the old name until the folder's move step.
- **Split of a big old file:** if the split adds a piece in the old folder, the guard refuses it. Do the split as part of the folder's move (the old file is deleted, the pieces live in the final home), or extract the reusable part into its final home now and keep the old file as a thin re-export until the folder moves.

`structure-baseline.json` holds only the two allowed import-exception lists. After removing an exception, lower them with `npm run structure:scan -- --write-baseline`; never raise them by hand.

**Before every push**, whatever the recipe: `npm run ready` (it comes with [#1623](https://github.com/shmuelbiller1/ledgerflow/pull/1623);
until that is merged, the steps in [`AGENTS.md`](../AGENTS.md) "Fewer test runs, and review comments"). It makes the generated files,
runs what your change reaches and says for each failure what to do. `npm run pins` (same pull request) refreshes the lists of who
may do what: read what it asks you to look at.

**When you change how money, stock or labels are posted:** `npm run play -- --minutes 10`. It plays made-up companies in random order,
new ones every time, and holds the books to a second calculation after every step. A play that fails gives its number and the command
to play it again; make a small test of the steps that are needed, then fix. `--only stock` plays one kind; `scripts/play.mjs` has the rest.

## 1. Fix a bug

1. Write the test that shows it, and see it fail. Name the pull request or issue in its first comment.
2. Find the one place that owns the wrong value or action. Look who else calls it (`git grep` its name): the same mistake is often
   in a second place, or a second place works around it.
3. Fix it there, not in the screen that shows it. See the test pass, and the tests of the files that call it.
4. Tick the item where it is written, with the pull request number.

## 2. Something a person can do that changes saved data: a command

Example: `git show ffff48637` (correct a home currency). Smaller: `src/server/commands/scheduledWork.ts`.

1. `src/server/commands/<area>.ts`: an `input` (a strict `z.object`), `roles` (`OWNERS`, `LEDGER_WRITERS`…: the fewest that need
   it), `apiKeyScope`, `peopleOnly: true` when no app and no assistant may do it, `risk`.
   - `handler` checks and saves inside the transaction it is given. Refuse with `CommandRefusal(sentence, status, CODE)`: say what to
     do about it.
   - `preview` says what would happen. Nothing is saved there.
   - `audit` writes the line in the history. `inverse` names the command that undoes it, or null with the reason.
   - `describe` is what the assistant and the API documentation show: a sentence with what it is *not* for, an example, the refusals.
2. Register it in the list for its area: `src/server/commands/barrels/`.
3. `npm run commands:generate`: tools for the assistant, client and API. Never edit those files.
4. The screen calls `runNamedCommand(name, input, { workspaceId })` (`src/lib/commandByName.ts`). It shows success only after the answer.
5. Tests on a real database: it saves; the wrong role and another company are refused; the same request twice acts once; undo brings
   back what was there.
6. The security lists: `npm run pins`.

## 3. A new saved field

Example: `git show 784cd22f7` (a default currency on a label value). For a setting of the company: `git show 4120eeccc`.

1. The type in `src/model/`.
2. The migration (recipe 7): the database refuses a field it does not know. Add it to `allowed_keys` of its table in `lf_rules`, and to
   `immutable_keys` as well when only the server may change it.
3. The command's input, and what it saves. A field that a browser may not set has to be refused or dropped there too.
4. `src/tests/schema-drift.test.ts` for a field of the company.
5. The screen: edit it where it is seen (`InlineEdit`), with a default that says whose it is.
6. Follow the field to where it should be read: copies, imports, exports, what recurring documents and quotes hand on. A test that
   saves, reads again and changes it.

A saved record that has no such field yet must still work: say in the code what a missing one means.

## 4. A new screen, settings page or report page

1. The component in `src/components/<area>/`. Start from the most similar screen and the shared parts in `src/components/ui/`;
   [`UI_GUIDE.md`](UI_GUIDE.md) and [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) say which.
2. `src/config/registry.tsx`: a main page in `VIEW_COMPONENTS` and `APP_TABS`; a report in `REPORT_COMPONENTS` and
   `REPORT_TABS_REGISTRY`; a settings page in `SETTINGS_COMPONENTS` and `SETTINGS_TABS_REGISTRY`.
3. Its texts and its help sentence (recipe 6).
4. A list it reads from the browser's store: `useLedgerCollections('invoices', …)`, or it stays empty.
5. Show the four states: loading, nothing yet (and what to do), failed (and try again), and what a viewer who may not change it sees.
6. Look at it: 390 and 1280 wide, light and dark, English and Hebrew.

## 5. A figure or a report

1. The calculation is a pure function that gets the entries, the accounts and **the books' currency**: `src/server/reports/`. First look
   whether it exists; a second calculation of the same number will one day say something else.
2. Only `isPostable` entries, `lineAmount(line, entry, currency)` for amounts, `resolveAccountRole` for what an account is.
3. The address in `src/server/routes/reportRoutes.ts`, with its row in `src/server/reports/reportContracts.ts`: every filter it takes is
   applied, every other one refused. Never dropped in silence.
4. The page (recipe 4), CSV with the shared writer, and the explanation of a figure.
5. Tests with figures you worked out by hand, different in every month, project and company; in two currencies, one of them yen or
   dinar; and that two reports that show the same number agree.

## 6. A text on the screen

[`I18N.md`](I18N.md) has the details.

1. The English row in `src/locales/en/<area>.json` and the Hebrew one, with the same ID and in the same place, in
   `src/locales/he/<area>.json`. A name in braces (`{count}`) is filled in by the screen.
2. In the screen: `const t = useArea(area)` and `t('the.id')`. No text written in the component.
3. Never decide anything by the words of a text: it can be in another language. Use a code or a field.
4. What is *saved* (a description, a memo) stays in the words it was saved in. Only the screen translates.

## 7. A migration

1. A new file `supabase/migrations/<date and time>_<what>.sql`. Never change one that is on `main`.
2. It must be safe to run twice, and correct while the old program still runs: first add, and take away only in a later one.
3. Say in its first lines why, what it changes and what it does not. A new table also needs `workspace_id`, its row in `lf_rules`,
   policies, and lines in `supabase/tests/rls.test.sql`.
4. `node scripts/migration-checksums.mjs`, and commit the file it changes.
5. Test it on a real database, also with records from before it.
6. Write "Migration: yes" in the pull request. AI #1 runs it on the live database after the merge, never before.

## 8. A way to pay, settle or write off

"Whatever settles an invoice, a bill or a credit" in [`DEVELOPER_WORKFLOWS.md`](DEVELOPER_WORKFLOWS.md) (with
[#1627](https://github.com/shmuelbiller1/ledgerflow/pull/1627)): take the amounts with `documentOpen` and `takeFrom`, never with a rate of
your own. This one always needs a strong model's review.

## 9. A new kind of entry in the books

Give it a `metadata.type`, and say in `src/lib/recordEntries.ts` how it is undone (with #1627; a test asks for it). The question that
decides: if only this entry were reversed, would something else (a status, a quantity, a schedule) still say it had happened?
