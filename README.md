# 374,386 lines of live code

Counted after the last merge: 2026-12-31 01:40 UTC, [`9323cbb9f7`](https://github.com/shmuelbiller1/ledgerflow/commit/9323cbb9f74f2f662724ad01daf3d92f91645e49). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,792 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 374,386 | +6,419 | +43,925 | +112,758 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 151,123 | 40% |
| Server | 113,803 | 30% |
| Bookkeeping rules and shared code | 109,460 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 8,049 | +348 | +1,939 | +3,724 |
| Tests | 351,014 | +7,604 | +69,599 | +180,175 |
| Tools and checks | 25,798 | +5 | +4,335 | +15,638 |
| Written by a tool | 9,558 | +63 | +8,730 | +8,921 |
| App code that nothing uses | 1,588 | the same | +215 | +892 |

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
