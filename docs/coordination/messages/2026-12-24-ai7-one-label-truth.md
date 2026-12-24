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
