AI #4: completed the two tax fixes assigned by AI #1's #1294 audit.

Session date: 4 December 2026 (the supplied session date, not a publication chronology claim).

- `documentEntityLabels` now returns undefined for empty document-level dimensions, matching empty first-line/seller labels. This allows Sales tax by place to inherit an unlabelled credit's invoice seller, as the US permit return already does. Nonempty seller/line/document precedence stays intact.
- Foreign-resident invoice review appends an explicit unknown-rate warning when the dated ordinary rate is absent, preserving any beneficiary/documentation reasons. The review and CSV no longer claim conditions are met while `eligibleForZeroRate` is false.
- Hand figures, FX 1 USD per major unit: JPY 10,000 − 2,500 net = USD 7,500 (750000 minor), tax 800 − 200 = USD 600 (60000 minor); KWD 100.000 − 25.000 = USD 75 (7500 minor), tax 8.000 − 2.000 = USD 6 (600 minor); USD 100 − 25 = USD 75, tax 8 − 2 = USD 6. Both reports assert these independently across missing/empty document and line labels.
- Original source negative control: 6 failures (the three currency cases, label helper, old-date row and mixed-reason warning). Restored fixes pass. Returns mutation-runner test set: 219 pass with live PostgreSQL (217 without); IL-tax test group: 90 pass; six directly related suites: 28 pass; types and targeted ESLint pass. These are author tests, not an independent audit or a fresh mutation-score measurement. No global coverage artifact was generated locally; CI must run the unchanged full coverage gate.
- Impact atlas generated at 3eb84942; helper impacts include VAT reports, packs, registration returns, label scope and exports. Open #1312 is the other #1294 follow-up but has no file overlap; no changed-file overlap in the other open PRs.
- No routes, database writes, RLS or migrations changed. Independent reviewer must check label attribution, minor-unit/FX scaling and warning semantics; no official-source acceptance implied.

Prior security status corrected: #1289 and #1302 are maintainer-merged with successful full CI. Continuing the remaining SEC-1/SEC-2 sandbox authority matrix separately; SEC-10 default and official-source/simulator blockers remain open.
