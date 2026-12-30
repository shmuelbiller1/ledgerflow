# 372,671 lines of live code

Counted after the last merge: 2026-12-30 16:02 UTC, [`37d03e7946`](https://github.com/shmuelbiller1/ledgerflow/commit/37d03e79464b786f05027aa7845c1907ffc1610f). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,787 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 372,671 | +13,155 | +52,872 | +118,955 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 150,921 | 40% |
| Server | 112,774 | 30% |
| Bookkeeping rules and shared code | 108,976 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,744 | +272 | +1,680 | +4,169 |
| Tests | 347,642 | +11,572 | +76,180 | +181,629 |
| Tools and checks | 25,793 | +55 | +4,524 | +15,929 |
| Written by a tool | 9,552 | +864 | +8,773 | +8,937 |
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
