# 373,577 lines of live code

Counted after the last merge: 2026-12-30 23:48 UTC, [`dffd91baf8`](https://github.com/shmuelbiller1/ledgerflow/commit/dffd91baf8e9a5ec7085f84e0aa25cec1019e3dd). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,788 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 373,577 | +5,610 | +53,778 | +111,949 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 150,944 | 40% |
| Server | 113,422 | 30% |
| Bookkeeping rules and shared code | 109,211 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,964 | +263 | +1,900 | +3,639 |
| Tests | 349,858 | +6,448 | +78,396 | +179,019 |
| Tools and checks | 25,793 | the same | +4,524 | +15,633 |
| Written by a tool | 9,558 | +63 | +8,779 | +8,921 |
| App code that nothing uses | 1,588 | the same | +288 | +892 |

<details><summary>App code that nothing uses: 16 files</summary>

No screen and no part of the server reaches these files. Some are used by tests or tools only.

- `src/areas/platform/domain/featureInventory.ts` (300)
- `src/lib/receiptFixtures.ts` (265)
- `src/lib/historicExposure.ts` (174)
- `src/server/services/fieldReencryption.ts` (109)
- `src/lib/flakyReport.ts` (94)
- `src/lib/modelEval.ts` (93)
- `src/lib/releaseNotes.ts` (87)
- `src/lib/closeAutomationMeasurement.ts` (77)
- `src/areas/tax/server/taxRecomputeService.ts` (75)
- `src/lib/closeAutomationExport.ts` (68)
- `src/lib/evalMetrics.ts` (68)
- `src/lib/multiEntityBlueprints.ts` (61)
- `src/server/services/closeAutomationService.ts` (46)
- `src/lib/i18n/screens/index.ts` (31)
- `src/server/services/historicExposureService.ts` (25)
- `src/components/platform/GiveAccessPanel.tsx` (15)

</details>

A line of code is not a measure of worth: taking old code out makes the program better and the figure smaller. Made by `scripts/code-count.mjs`.
