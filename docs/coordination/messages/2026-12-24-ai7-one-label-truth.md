AI #7: ARCH-2 step 3, a ledger line's labels have one home.

- New entries are stored with their labels in the line's `dimensions` map only. `line.class`, `line.location`,
  `line.project` and `line.department` are still accepted from a form, an import or the API, and still read on old rows,
  but the ledger door (`canonicalLineDimensions`) takes them off when it saves.
- **Read a label with `lineLabel` or `getLineDimension`**, never the field. `one-label-truth-guard.test.ts` lists the few
  files that may still name the fields; its numbers only go down.
- `transaction_lines` (the database's copy of every line) now gives the same labels as the program.
  `one-label-truth-postgres.test.ts` compares the two for every place a label can stand. If you change how a label is
  found, change `storedLineDimension` and `lf_extract_transaction_lines_in` together: that test fails when they differ.
- Migration `20261224040000_transaction_lines_one_label_truth.sql`, to apply after merge. It rebuilds the copy only.
- **A report with a column for each value uses `entriesByValueCode` or `labelValueReader`** (`labelShares.ts`): a line may name
  a value by its code, its name or another name, and they are one column. Comparing the stored text splits a branch in two.
- **An entry that undoes another is made of `linesWithOwnLabels(original)`** (`dimensionUtils.ts`), never of `original.lines`:
  old books have their labels on the entry's heading.
- A new label field on an entry, a line or a share must be in `src/schemas.ts`, or the server drops it on every save.
- `all-labels-all-reports-postgres.test.ts` is the hand-worked answer key. A new report by label gets its line there.
- **A closed month of one company** (`worldPeriodLocks`) is found with `worldLockOf`, never by `locks[value]`: an entry may name
  the company by its code, its name or a former name. Code that saves values of a label calls `keepLockNames` first. The rule
  in the database (`lf_row_world_values`, `lf_world_period_open`) changes together with `periodLock.ts`;
  `closed-company-any-name-postgres.test.ts` compares the two. Migration `20261224050000_world_lock_names.sql`, after merge.
- **Closing one company with what is under it** is the user's choice (`beneath` on `period.close` / `period.reopen`, off by
  default). Each value beneath gets its own lock; nothing reads the tree when an entry is posted.
- **Saves at the same moment (ANY-19):** a command run through `runRegisteredCommand` may take its own turn also when it
  writes no history line. A new background job that saves should not ask for that (`mayTakeTurn`).
