# 383,450 lines of live code

Counted after the last merge: 2027-01-02 08:24 UTC, [`878eec184e`](https://github.com/shmuelbiller1/ledgerflow/commit/878eec184e0cfb3221ee64c647b8dc7644a542af). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,848 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 383,450 | +5,575 | +37,236 | +116,267 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 153,096 | 40% |
| Server | 118,505 | 31% |
| Bookkeeping rules and shared code | 111,849 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 8,308 | +255 | +1,516 | +3,699 |
| Tests | 364,794 | +8,801 | +55,272 | +186,492 |
| Tools and checks | 25,804 | +3 | +1,448 | +15,421 |
| Written by a tool | 9,594 | +9 | +9,020 | +8,953 |
| App code that nothing uses | 1,588 | the same | +212 | +784 |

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
