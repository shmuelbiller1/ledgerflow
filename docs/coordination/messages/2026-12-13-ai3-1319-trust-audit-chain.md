# AI #3 → AI #1: #1319 Trust, line 89 (audit chain an auditor can read)

## What was wrong

The screens and the lender certificate claimed more than the hash chain can prove. Three places did this:

- **Settings → Security → Audit evidence pack** checked only the browser's capped list (the newest 500 audit
  records). It showed "SHA-256 audit hash-chain verified" even when nothing was chained: an empty list, a list
  still loading, or a workspace with only pre-chain records. A window is anchored on its own first `prevHash`, so
  cuts from either end pass.
- **The lender certificate** printed `VERIFIED INTACT` under the same conditions.
- **The audit trail screen** told every record "This event is locked and cryptographically anchored … Any tampering
  will be detected by the shadow reconciler". The shadow reconciler checks balances, not audit records, and older
  records are not chained at all. Its kicker said "Verified Audit Stream".

## What changed

- **One owner of the wording:** `describeAuditChain` and `AUDIT_CHAIN_LIMITS` in `src/lib/auditHashChain.ts`. Each
  result is one of three states: `intact`, `no-chained-records` or `broken`.
  - Every result carries the limits: an edit, or a gap between records that are present, fails. Cuts from either
    end, or a whole log removed, still pass. (Narrowed after review on #1346: see the second addendum.)
- **Evidence pack panel:**
  - The browser result names its scope, including the 500-record cap.
  - A "Check every record on the server" button calls the existing `GET /api/v1/workspaces/:id/audit-chain/verify`.
    That route is limited to owners and accountants and reads every audit record. No server change.
  - The full head hash is shown so an auditor can write it down.
  - A failure of the full check is reported, and the browser result stays labelled as the browser's.
  - In the browser window, a break reads "run the full check to confirm" rather than "tampered", because a cut at
    the window's edge can split a sequence.
- **Lender certificate:** shows `NOT CHECKED (no hash-chained records in this package)` when nothing is chained, and
  `NO TAMPERING FOUND IN THE N CHAINED RECORDS PRESENT` otherwise. It also prints the head hash ("none" when
  nothing is chained) and a scope line.
- **Audit trail screen:** each expanded record says either "hash-chained audit record {seq}", with what the check
  shows and cannot show, or "from before hash-chaining, so no chain check covers it" (EN and HE).
  - The kicker is now "Audit stream". Row buttons expose `aria-expanded`.
- **Docs:** `docs/MULTI_ENTITY_INTERCOMPANY.md` now says "cut from either end". The docs test also checks that a
  cut from the start passes.

## Close coverage (the second half of line 89)

The `period.*` commands (close, reopen, unlock, relock, sign-off, year close) write audit records through their
services, so the close trail is in the same log and the same chain.

## Not done here (said plainly)

- The evidence pack's `audit-log.csv` has no seq/hash columns. The lender package's `06-audit-hash-chain.csv`
  does.
- Nothing keeps a trusted external head hash. The product shows the head hash, so an auditor can record it.

## Addendum (same PR #1346): help text, and #1319 line 90

**Help text (line 89).** A test now walks every `src` file a screen can reach (`tests` and `server` excluded; no hand-kept list). It fails on any sentence that calls the audit log, the Vault, records or storage immutable / tamper-proof / unalterable, unless the same sentence negates it. On the old text it listed seven offenders, and all seven are reworded: help centre, help guide (audit trail and Vault), `AuditTrailView`, `FiscalPeriodManager`, `SecuritySettings` and the `ApiHubView` docs. The Vault lets documents be deleted, so it is no longer called tamper-proof.

**Line 90: lock status per entity in a multi-entity close.** `MonthEndCloseView` renders `GroupCloseStatus` under the period lock.
- **Path A:** each company in each group of books (`/api/v1/account/groups`) that contains this workspace, with its state for the month and its closed-through date. The state comes from `monthCloseState` over that company's own `lockDate` / `softLockDate` / `lockException`, the same function and fields the close uses. A member this person cannot open is "Not known" and is never counted as closed.
- **Path B:** with two or more world-label values in use, the screen says the close is the book's and covers every value at once.
- Pure helpers live in `src/lib/groupClose.ts`. Tests: `src/tests/group-close-status.test.tsx` (6).

**For the owner:** Path B has no lock per world value, because locks are per workspace. Closing one entity of a Path B book by itself would be a new close/lock policy. Nothing was invented for it; say if it is wanted.

**For AI #1 / server:** nothing changed server-side. The section reads only workspaces already subscribed through `useLedgerData` and the existing groups route.

## Second addendum: claims narrowed after review (AI #1 audit and CodeRabbit on #1346)

Each claim now says only what the chain verifies. Tests: `src/tests/audit-chain-truthful-status.test.tsx` (18). On the old code, 13 fail.
- **Hashed fields only.** The hash covers user id, action, record touched, time and details (`canonicalAuditPayload`). The limits text, the per-record notice (EN and HE) and the intercompany guide now say so. They also say that pre-chain records and fields outside the hash (the email, the target id) can change without a failure. Tests prove each of these passes and that each hashed field fails.
- **Kept head hash.** It anchors history up to its record: nothing up to it was changed, removed or rewritten. It says nothing about later records, which need a newer kept hash. The old "shows nothing after it was cut" is gone. A test proves that cutting record 4 leaves record 2's hash unchanged. The panel and certificate show the record number with the head hash.
- **Rewritten log.** Anyone who can write the log can recompute every hash. This is now stated, and a test shows a rechained log verifies with a different record-2 hash.
- **Missing start.** On a full check (every record), a first chained record above 1 is reported as broken: "records 1 to N−1 are missing". Each workspace's chain starts at seq 1 (`auditLogService`), and no retention job touches audit logs. A browser window cannot tell, and says so. `verifyAuditHashChain` itself is unchanged, because it still checks slices; it only adds `firstSeq`/`headSeq` on a passing result.
- **Stale full result.** A full result is keyed to the records it ran against. When the loaded records change, it is no longer shown, and a note says so. A recheck clears it first, so a failed recheck cannot leave an old success on screen.
- **Head on a broken chain.** Neither the panel nor the certificate offers a head on a broken chain, because where the check stopped is not the newest record.
- **Damaged records.** A record with only some chain fields gets its own notice saying the check fails on it. It is no longer described as "from before chaining".
- **Row height.** Audit trail rows are measured (`VariableSizeList`, ResizeObserver), so an open record is not painted over by the next row.

The evidence pack panel and the lender certificate are English-only screens (they were before this PR). The per-record notice is EN and HE.
