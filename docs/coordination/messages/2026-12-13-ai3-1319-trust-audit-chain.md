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
    end, or a whole log removed, still pass. A head hash kept outside the books is what shows nothing after it
    was cut.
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
