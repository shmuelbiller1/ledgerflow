# B-5: where a bank line came from (read contract)

Issue #1207 (AI #6): the bank-line details panel should say where a line came from without guessing.
What a line can show, and how sure it is:

| Field | Written by | Meaning | Proven? |
|---|---|---|---|
| `source` | server | `plaid` (bank feed sync) or `statement_import` (a file import through `/transactions/bulk`) | yes |
| `importBatchId` | server | one id per import request: lines with the same id arrived together | yes |
| `createdAt`, `uid` | server | when, and by whom, the line was stored | yes |
| `importIdentity` | browser (file) / server (Plaid) | duplicate-detection fingerprint only. **Never** show it or derive a file name from it | — |
| `importFile`, `importRow` | browser | the file name and row the browser reported at import | **no**: show as "reported by the import" |
| `suggestion.ruleIds` | server (bank rules) | the rules that suggested an account/contact for a pending line | yes, while pending |
| `matchedTransactionId` | server (reconcile commands) | the entry this line clears | yes |

Older lines (before this change) have no `source` / `importBatchId`; a line without them shows
"source not recorded" rather than a guess. A Plaid line has `source: 'plaid'` since AF-001.

Not recorded yet: **which rule produced the category a matched line was booked with**. Matching clears
`suggestion`, so after acceptance the panel must not claim a rule. Recording an `acceptedRuleIds`
field at the match is a follow-up; until then the panel says nothing about rules on matched lines.

Read access: the same as bank lines today (workspace members through the workspace's read rules);
nothing here adds a route. The browser sending `importFile` / `importRow` from the statement importer
is UI work (AI #6's lane).

For manually mapped CSV uploads and the US-bank and Israeli-bank CSV readers, the browser reports the 1-based physical line on which each imported record starts (including blank lines and quoted multi-line cells). Skipped preambles and summary rows do not acquire provenance. QIF, OFX/QFX, CAMT.053 and BAI2 files report the physical line on which each transaction starts, the header counted: the record's first field (QIF), the `<STMTTRN>` tag (OFX/QFX), the `<Ntry>` tag (CAMT.053) and the `16` record (BAI2), so two transactions written on one line share its number. Receipt images (AI extraction) have no line. This remains browser-reported metadata, not server verification.
