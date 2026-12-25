# H06 evidence: stop switches, revoked authority, uncertain outcomes and preserved receipts

Issue: #1470, item H06 — "Exercise stop switches, revoke outstanding authority, reconcile uncertain outcomes and preserve receipts during rollback."

Branch: `ai3/1470-h06-stop-receipts`. It merges current `main` (`1563b3e6f`, which includes PR #1780's stop button) in the same push. The H06 story is this evidence file and `src/tests/h06-stop-receipts-postgres.test.ts`. To remove SonarCloud's 32 duplicated lines between the H06 test and `automation-stop-postgres.test.ts`, the shared stop-story setup and app helpers live in `src/tests/helpers/automationStopStory.ts` and both suites use them; the existing suite still passes with the same checks. No production code was changed.

## Test run

Throwaway local PostgreSQL, not a live site and not a live database:

- PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), extracted rootless under `/tmp/pgroot`, cluster `/tmp/pgdata`, port `57321`.
- Database `lf_test`, migrated with `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:57321/lf_test npm run db:test-setup`.
- Fictional books only: workspace `ws_h06_<random>` ("H06 Lantern Repair Books"), accounts `6000 Office Supplies` and `1000 Cash`, fictional descriptions `H06 ...`.

Command:

```sh
LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:57321/lf_test \
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic \
node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test \
  --test-force-exit --test-timeout=300000 src/tests/h06-stop-receipts-postgres.test.ts
```

Result: **1 test passed, 0 failed** (`H06 story: recording alone, stop, revoke, a lost answer shown as uncertain, then rollback keeps receipts`, about 2.8 s test duration; suite 4.4 s).

The existing stop-button suite `src/tests/automation-stop-postgres.test.ts` also passed **7 tests, 0 failed** against the merged #1780 stop code.

The screen was read, not opened in a browser: `src/components/platform/AutomationStopSetting.tsx:28` sends `workspace.automationstop`, and the test presses that same command. `src/components/ledger/SandboxManifestPanel.tsx:47` maps a group state of `uncertain` to **Uncertain**, and lines 58–59 show the receipt note.

## Five proofs and results

| Step | What the story did | Result |
| --- | --- | --- |
| 1. Recording alone, work, stop | Connected a fictional app and turned `record_alone` on (owner route `PATCH /connected-apps/:grantId/recording`, limit 5000 cents). The app recorded a 1200-cent entry and prepared a 9000-cent entry that waited for a person. Exported a backup before the run, then pressed `workspace.automationstop` as owner. | **Pass.** One entry was recorded (`H06 recorded by the app`); the over-limit draft waited; the stop wrote `scheduledWorkflows.allStopped.enabled = true`; the owner had the waiting-work message (`App run prepared work for you to check`). |
| 2. Already sent / about to run / nothing new | Captured the app grant context before the stop. While stopped: called `partnerPrepareDrafts` with that pre-stop context; ran due partner schedules; sent a new app `/drafts` call. | **Pass.** The pre-stop request recorded nothing and waited for a person; the due schedule kept its exact `nextRunAt`; the new call returned `403 AUTOMATION_STOPPED`; the books still held only the first entry. |
| 3. Revoke authority | Ended the stop, then revoked the recording connection through `DELETE /api/v1/workspaces/:ws/connected-apps/:grantId` as owner. Sent the next call with the old app token. | **Pass.** The next `/drafts` call was refused with `401 AGENT_GRANT_REVOKED` and recorded nothing. |
| 4. Unknown result, no double record, shown for a person | (a) A connected app sent `/drafts` with `Idempotency-Key: h06-lost-01`; its answer was thrown away, then found again through `GET /status/by-key` and retried with the same key. (b) A second over-limit draft was frozen into a manifest; a lost connection error was injected **after** the sandbox batch committed. Read the manifest, then approved again. | **Pass.** (a) `status/by-key` returned `decision: accepted` with `next: "It is recorded as you sent it."`; the retry returned `created: false` and the same draft id; exactly one entry existed. (b) The first approval returned a receipt with `status: uncertain`, `acceptedSteps: []` and note `Commit result uncertain. Check the sandbox before retrying.`; the owner's manifest read showed group state `uncertain`, and the posted entry existed once. The retry recovered the receipt (`note: Recovered receipt from the sandbox.`, `status: accepted`, accepted steps included) with still one entry. |
| 5. Rollback keeps receipts, messages and logs | Restored the backup taken before the run with `workspace.restorebackup` as owner. Read the manifest receipt, the owner's message and the run's audit logs through owner routes after the rollback. | **Pass.** All run entries were gone (books back to empty). The recovered manifest receipt was still readable via the owner manifest route with the same accepted steps and recovered-receipt note. The owner's notification was still in `GET /api/v1/account/my-data`, and the `AGENT_RECORDING_CHANGED`, `AUTOMATION_STOP_CHANGED` and `AGENT_GRANT_REVOKED` log rows were still in the owner's activity. The revoked connection stayed refused after the rollback. |

## Faults found and fixed

None. The H06 story passed without changing production code. No duplicate record, lost receipt, lost message/log, or revoked-key success appeared. No permission, rule, limit, baseline, timeout or test was weakened, and no test was skipped.
