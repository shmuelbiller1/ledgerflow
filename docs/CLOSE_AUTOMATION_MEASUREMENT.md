# Month-end close automation measurement

The Month-End Close screen already computes a month-scoped **no-touch bank rate** using `computeNoTouchRate` from `src/lib/practiceAutomation.ts` and displays it only when the needed data is ready: percentage and numerator/denominator. This is a measured indicator for the selected workspace/month, not a company-wide or market-wide claim.

## Definition and limits

- Denominator: bank-feed lines whose date is in the selected month.
- Numerator: lines linked to a postable transaction with evidence of a rule/history/automatic categorization, and no detected human edit.
- Pending lines, ignored/excluded lines, unmatched or non-postable linked transactions are not added to the numerator. The current implementation's denominator includes the bank feed's in-scope lines, including pending and excluded lines; review that definition before comparing workspaces.
- The metric is not a verified measure of all close work automated. It does not by itself establish that reconciliation, accruals, review, approval, or period close were automated correctly.
- It is null for an empty sample, and the UI withholds it when workspace data is incomplete. Report the month, sample size, numerator, exclusions and data completeness with any customer-specific figure.

No 80–90% or other general market claim is supported by a typical-workspace study in this repository. Use only observed workspace-specific results, with customer permission and the methodology above.
