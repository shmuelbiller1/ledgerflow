# 360,987 lines of live code

Counted after the last merge: 2026-12-29 07:58 UTC, [`8a62952500`](https://github.com/shmuelbiller1/ledgerflow/commit/8a629525007aa0a4aabf97ba534629d33e2a5260). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,728 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 360,987 | +12,621 | +44,955 | +111,152 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 148,546 | 41% |
| Bookkeeping rules and shared code | 107,259 | 30% |
| Server | 105,182 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,472 | +507 | +1,863 | +4,004 |
| Tests | 337,817 | +10,752 | +76,464 | +175,582 |
| Tools and checks | 25,738 | +236 | +10,024 | +16,084 |
| Written by a tool | 8,688 | +304 | +8,005 | +8,081 |
| App code that nothing uses | 1,588 | −88 | +385 | +1,090 |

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
