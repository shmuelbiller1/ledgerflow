# 369,476 lines of live code

Counted after the last merge: 2026-12-30 02:06 UTC, [`b647805d19`](https://github.com/shmuelbiller1/ledgerflow/commit/b647805d1923e041be137ebfc00dba91622a4157). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,770 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 369,476 | +9,960 | +49,677 | +115,760 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 150,112 | 41% |
| Server | 110,874 | 30% |
| Bookkeeping rules and shared code | 108,490 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,704 | +232 | +1,640 | +4,129 |
| Tests | 344,018 | +7,948 | +72,556 | +178,005 |
| Tools and checks | 25,793 | +55 | +4,524 | +15,929 |
| Written by a tool | 9,529 | +841 | +8,750 | +8,914 |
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
