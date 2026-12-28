# 353,881 lines of live code

Counted after the last merge: 2026-12-28 14:10 UTC, [`721762c877`](https://github.com/shmuelbiller1/ledgerflow/commit/721762c8770d92c42a1fc38728f3361b3b7c15de). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,690 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 353,881 | +10,712 | +48,206 | +104,046 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 145,820 | 41% |
| Bookkeeping rules and shared code | 105,717 | 30% |
| Server | 102,344 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,086 | +246 | +1,734 | +3,618 |
| Tests | 332,425 | +15,455 | +78,679 | +170,190 |
| Tools and checks | 25,736 | +398 | +10,770 | +16,082 |
| Written by a tool | 8,646 | +321 | +7,975 | +8,039 |
| App code that nothing uses | 1,676 | +300 | +343 | +1,178 |

<details><summary>App code that nothing uses: 18 files</summary>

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
- `src/server/reports/reportCoverage.ts` (67)
- `src/lib/multiEntityBlueprints.ts` (61)
- `src/server/services/closeAutomationService.ts` (46)
- `src/lib/i18n/screens/index.ts` (31)
- `src/server/services/historicExposureService.ts` (25)
- `src/server/reports/reportNotes.ts` (21)
- `src/components/platform/GiveAccessPanel.tsx` (15)

</details>

A line of code is not a measure of worth: taking old code out makes the program better and the figure smaller. Made by `scripts/code-count.mjs`.
