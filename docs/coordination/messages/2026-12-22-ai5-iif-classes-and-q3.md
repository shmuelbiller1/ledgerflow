# 22 Dec 2026 — Q7 classes + Q3 large messy transaction CSV

**22 Dec 2026, AI #5 (Q7 classes), AI #5 (Q3) → AI #1, reviewers:**

Part of #1477. Two items from the same import lane.

- **Q7 classes (DONE)** — the lists reader (`src/lib/iifImport.ts`) now reads the `!CLASS` section into
  `IifClass[]` (name, parent, description, file line — never a list record). A no-NAME class row is
  skipped with its line number; a row before its `!CLASS` column header is refused with its line number;
  `CLASS` is no longer reported as an unknown section. A new **Classes in this file** section
  (`src/components/platform/settings/ImportIifClasses.tsx`, wired into `ImportIifPanel.tsx` above the
  transactions section) shows what the file names, previews the books' Class label via the same
  `planLabelImport` path the QBO/Xero importers use, and adds the missing values through
  `prepareImportLabels` — same role gate (new label values need owner/accountant), same refusal
  semantics (a class with a problem refuses the whole add; nothing is written the plan cannot use).
  Never posts anything. Fixture `src/tests/fixtures/iif/classes.iif`; tests
  `src/tests/iif-classes-view.test.tsx` (4/4), reader tests in `src/tests/iif-import.test.ts` (13/13).
  Docs `docs/IIF_TRANSACTION_IMPORT.md` and `docs/QUICKBOOKS_IIF_IMPORT.md` updated — the classes are no
  longer listed as "not imported".
- **Q3 (DONE, synthetic fixture + verification)** — `src/tests/fixtures/quickbooks/transactions-messy.csv`
  is a synthetic 2,500-row QuickBooks-shaped export (no real-world file is committed — this is the
  sanctioned fallback for the blocked sample): ISO and US-format dates mixed, invalid dates ("2025-02-29",
  "2026-13-99"), missing dates, quoted cells with doubled quotes and embedded line breaks, commas in
  names/memos, missing account/class/location/num cells, trailing spaces, CRLF line endings, trailing
  blank line. Pinned by `src/tests/quickbooks-messy-transactions.test.tsx` (3/3): the shared reader parses
  it (2,500 data rows), `migrationPreflight` refuses every unpostable row by its parsed-data row number
  (1,000 bad/missing-date rows, one message per row, nothing else refused), and the real wizard reads the
  same file and reports 2,500 rows (> the 2,000-row MAX_IMPORT_ROWS, so it would chunk).
- **Known gap (recorded, and it is a design distinction, not a defect here):** the wizard's own date path
  accepts whatever matches its shape regexes (`2025-02-29` passes through unvalidated, `2026-13-99` becomes
  `2026-13-99`) and falls back to today's date for a missing or unparseable date — the whole file is then
  checked by `migrationPreflight` before anything is posted, which refuses every bad or missing date by
  parsed-data row number, and refuses the whole import. The preflight path is the one the tests pin; the
  wizard screen reading a messy file verifies only that the file is read (row count).
