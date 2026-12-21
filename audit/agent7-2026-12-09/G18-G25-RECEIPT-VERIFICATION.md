# AI #7 G-18/G-25 receipt capture verification — 9 December 2026

**Disposition: partial (`[~]`).** The owner scope decision from #894 is now settled, and source/component tests cover the vendor-bill and reimbursement-draft branches. This pass also hardens retry/duplicate handling. It does **not** establish a real-Postgres saved-draft/attachment readback or physical-device camera acceptance. Do not tick G-18 or claim device acceptance from this evidence.

## Snapshot and scope

- Branch: `arena/185b663f-ledgerflow`; base at start of this task: `6a64ff6430bc132358995634ee383a799e845158` (the local merge of `origin/main`).
- Queue: AI #7, second active item, G-18/G-25. Open-PR search found no AI #7/receipt-capture overlap.
- #894 is **closed**. The lead decision recorded there says the vendor bill does not represent a colleague who paid personally; G-18 requires a separate receipt-backed reimbursement claim draft without a payee or submitter until “Say who paid” submits it in place.
- This is a focused workflow check, not a function-by-function independent audit or a release certification.

## Source-backed behavior

1. `QuickCreateMenu` exposes **Snap a receipt** to ordinary writers. `SnapReceiptDialog` uses `accept="image/*" capture="environment"` (a browser/platform hint only), checks image MIME and the 700 KB cap, previews the file, and requires a typed/parsed amount and date.
2. “The business” requires an active vendor and saves a vendor bill draft. “I did, to be paid back” saves `receiptClaimDraft`: a bill-shaped record with `status: 'draft'`, `posted: false`, zero paid, no vendor/payee and no submitted claimant. It is not an approver-queue claim until the existing claim form identifies who paid and submits that same record.
3. Both branches save the receipt document, save the draft with `metadata.receiptDocId`, then link the document row to the same bill ID. The saved-document link and metadata pointer are separate writes; the UI reports link failure rather than inviting a duplicate save.
4. Drafts are not ledger postings. `src/lib/snapReceipt.ts` / `src/lib/expenseClaims.ts` create drafts with `posted: false`; `src/services/ledgerPost/billPosting.ts` returns before posting new draft bills. `src/tests/draft-documents-saved.test.ts` checks the draft bill command has no transaction entries (its fetch boundary is mocked). This means no GL transaction entries, not “no server write.”
5. `ExpenseClaims` shows receipt drafts under **Receipts waiting for “who paid?”** and opens the existing claim form prefilled. `src/tests/expense-claims.test.tsx` covers that a receipt draft is not submitted/approvable and the existing submit path updates the same draft rather than making a second claim.

## Retry, duplicate and refusal hardening in this batch

- A save-in-progress ref prevents a second save even if another click reaches the handler; the controls and file picker are disabled while saving.
- A new attempt creates one stable bill ID, operation ID, timestamp and posting day. The bill command is given that identity through `addEntity`, whose command path already accepts a `SaveAttemptIdentity` for retry/replay.
- The document-create call now receives that operation ID through `saveDocument` → `runNamedCommand` (`Idempotency-Key`). Its exact payload is retained for retry. The bill retry likewise reuses the same identity and the same input. After a failed write, fields that could change that payload are frozen; the photo picker stays disabled during retry.
- Refusal tests verify: a failed document save stops before bill creation and reuses its idempotency key on retry; a failed bill save keeps the dialog open and retries with the same photo and bill identity/payload; and duplicate clicks make one bill request. A refused write is not reported as a success. Link failure remains a warning after the bill is saved, so the UI does not invite creating another bill.

These retry/duplicate assertions use injected write stubs. They prove UI request identity/reuse, not server idempotency against a database.

## Change-impact check

`code-atlas` generated an index at the task base revision and inspected the receipt dialog, `recordWrites.ts`, and its direct test. The dialog is mounted from `QuickCreateMenu`; `recordWrites.ts` is a high-fan-in shared helper, so the change there is strictly additive: an optional idempotency option on `saveDocument`, with existing callers unchanged. TypeScript checked the repository and the receipt/document/claims suites exercised the changed path. The atlas reports syntactic module fan-in, not proof of runtime call paths or financial correctness.

## Checks run

- `NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx --test --test-force-exit src/tests/eu-c4-snap-receipt.test.ts src/tests/eu-c4-snap-receipt-dialog.test.tsx src/tests/expense-claims.test.tsx src/tests/draft-documents-saved.test.ts` — **38/38 passed**.
- Node 24 `tsc --noEmit` — passed (`npx -y node@24 --max-old-space-size=2800 ./node_modules/typescript/bin/tsc --noEmit`).
- ESLint on the changed component, record-write helper and dialog test — passed; `git diff --check` — passed.
- Attempted `npx playwright test e2e/eu-d2-phone-jobs.spec.ts --grep 'snap a receipt'` — **not run**: Playwright Chromium is not installed. The test runner's app startup also logged that no database is configured. Even when run, this journey sets a synthetic Playwright file; it is not a native camera test.

## Evidence boundary / remaining acceptance

- `LF_TEST_DATABASE_URL` and `DATABASE_URL` are unset in this environment; there is no local Postgres service. The signed-in component test exercises request serialization but mocks `fetch`, and `draft-documents-saved.test.ts` mocks the posting boundary. Therefore **a real saved document + draft bill and their attachment link have not been read back from a real database in this pass**.
- No physical iOS or Android device was available. The native camera launch, camera file format/size behavior at the 700 KB limit, and device rotation/focus remain unverified. Do not turn the `capture="environment"` attribute or synthetic file-picker tests into a device claim.
- No server posting, schema, or migration code was changed. `#857` is closed; this path does not bypass the existing expense-claim submit/approval flow.

**Queue disposition:** keep G-18/G-25 `[~]`. Scope is resolved by #894 and source-level behavior/retry coverage is present; still needed are an isolated real-DB round trip (draft + document row + link, with zero ledger transactions) and witnessed iOS/Android camera checks. G-18 stays unticked until those are evidenced.

## Follow-up verification — 9 Dec 2026

- The SonarCloud finding from PR #1323 (`Math.random()` fallback at `SnapReceiptDialog.tsx:169`) was fixed on the same branch with `globalThis.crypto.randomUUID()` and pushed as `5fb35271091ddc80f8c17a8ff3463e37c04ea6de`.
- The focused receipt-dialog suite now passes **12/12** after `npm ci --ignore-scripts` restored dependencies.
- PR #1323 CI run `48589352040` completed successfully, including SonarCloud Code Analysis, lint/typecheck/database rules, all four unit shards, the production build, and the coverage gate. The browser suite was skipped because this was classified as a unit-test-only change; it is not device evidence.
- A Playwright attempt in the local environment still could not execute because the Chromium binary is absent. Its server also reported that no database was configured. The application is configured for Supabase project `<hosted-supabase-project-ref>`; the user identified the other project, `<secondary-supabase-project-ref>` (`ledger flow`), as the empty database rather than the one in use. A read-only table-list query to that secondary project timed out, and its database health check reported `UNHEALTHY`. No test writes were made to either project. A local PostgreSQL/docker service is also unavailable in this workspace.
- The user cannot currently perform witnessed native-camera checks on iOS or Android. G-18/G-25 remains partial and is still the active AI #7 queue item; do not proceed to G-19/H-15 until the remaining acceptance evidence is supplied or an explicit scope decision is made.

## 17 December update — #1410 supersedes #1323

OPEN-1542 and OPEN-1575 remain in progress. The dialog tests exercise two mounted dialogs sharing a simulated Web Lock, plus reopening after a lost response. The scoped checkpoint contains the draft and operation IDs, creation timestamp and posting day. A checkbox cannot clear it without a matching bill in the ledger store and an available lock. After a failed save, Resume previous receipt reuses the stored identity when the original photo and details are supplied again. Legacy ID-only checkpoints lack the replay key. The lock does not coordinate different browsers or devices.

Local checks: 21 dialog tests, 13 browser/database security tests and TypeScript passed. Still needed: isolated Postgres readback of the draft and linked document with no ledger posting, and witnessed native camera capture on iOS and Android. OPEN-1512 concerns currency parsing, not retry behavior, and is unchanged.
