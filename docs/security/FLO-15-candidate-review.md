# FLO-15: individual review of the remaining candidate commands

**Scope.** FLO-15 opens safe command expansion and replay/undo. This review covers every command the
`docs/security/flo-command-inventory.json` triage lists as not admitted (the 21 candidates across the
`high-risk-*`, `external-or-two-phase-candidate`, `transaction-and-preview-candidate`,
`read-only-candidate`, `external-fact-source` and `protected-consignment-stock` groups). It is the
"review remaining candidates individually" step. **No command is admitted by this review**: admissions
require AI #1's independent review, and the standing rule is no command-admission expansion without it.

**How each blocker was established.** A command becomes a sandbox step only when `stepCommand(name)`
(`src/server/commands/sandboxStepCommands.ts`) admits it. The door refuses a command when its area
(the part before the dot) is not in `STEP_AREAS` and the name is not in `EXTRA_STEPS`, or when it is
in `STEP_DENIED`, or when `scope === 'person'`, or when it has a `defaultOperationId` (a legacy
two-phase operation). The precise door reason for each candidate was checked against the live registry.
The substantive concern was read from each command's own `handler`/`prepare`/`preview`/`inverse`.

## Summary

| Command | Door blocker | Substantive concern | Recommendation |
|---|---|---|---|
| `contact.merge` | `STEP_DENIED` | starts its own transaction; high-risk merge, no undo | keep denied |
| `contact.delete` | `STEP_DENIED` | starts its own transaction | keep denied |
| `savedlist.facts` | `STEP_DENIED` | fetches outside fact data | keep denied |
| `inventory.consignmentmove` | `STEP_DENIED` | consignment custody/cost/reversal lifecycle | keep denied |
| `account.merge` | area `account` not admitted | bulk re-attribution, removes account, no undo | prepare |
| `account.mergepreview` | area `account` not admitted | read-only preview | convert to a read tool |
| `dimensions.migrate` | area `dimensions` not admitted | one-way bulk rewrite of many entries | prepare |
| `workspace.applytemplate` | area `workspace` not admitted | replaces/adds chart, no undo | prepare |
| `workspace.dimensionnodesmigrate` | area `workspace` not admitted | bulk node write + clears legacy field | prepare |
| `workspace.importrecords` | area `workspace` not admitted | bulk import (≤2000 rows), paired undo | prepare |
| `workspace.undoimport` | area `workspace` not admitted | undoes an import, keeps used rows | prepare |
| `numbering.update` | area `numbering` not admitted | numbering policy change | prepare |
| `tax.file` | area `tax` not admitted | computes/keeps a tax return, no undo | prepare (financial review) |
| `workspace.nextnumber` | area `workspace` not admitted | reserves a scarce number that persists | keep denied as a step |
| `audit.deep` | area `audit` not admitted | queues a background worker | keep denied as a step |
| `integration.retryexception` | area `integration` not admitted | re-ingests from provider in `prepare` | keep denied as a step |
| `lease.capitalize` | area `lease` not admitted + `defaultOperationId` | two-phase, live job designs the step | keep denied as a step |
| `revenue.recognize` | area `revenue` not admitted + `defaultOperationId` | two-phase, live job designs the step | keep denied as a step |
| `integration.dismissexception` | area `integration` not admitted | status change on a quarantine record | prepare |
| `workspace.savetemplate` | area `workspace` not admitted | bounded chart→template save, no undo | prepare |
| `reportschedule.preview` | area `reportschedule` not admitted | read-only preview | convert to a read tool |

## Kept denied (refuse as a sandbox step)

These are refused at the door for a reason that a draft step cannot satisfy without a design change.
They stay denied; no admission is proposed.

- **`contact.merge`, `contact.delete`** — in `STEP_DENIED`. Both start their own transaction
  (`mergeContacts` / `deleteContact` in `workspaceHousekeeping.ts`) and cannot draft inside the
  sandbox stage, which runs the command under the `lf_sandbox` overlay role in one serialized
  transaction. `contact.merge` is also high-risk with `inverse() { return null }` ("cannot be undone").
  Admission would need the handler refactored to draft inside the stage, a high-risk two-step
  acceptance, and an undo path.
- **`savedlist.facts`** — in `STEP_DENIED`. Fact sources fetch outside data; the inventory's
  `external-fact-source` note requires a separate effect and privacy review. No admission proposed.
- **`inventory.consignmentmove`** — in `STEP_DENIED`. Consignment custody, ownership, cost cohorts
  and the reversal lifecycle require an independent Flo review before assistant replay; the dedicated
  stock workflow stays available. No admission proposed.
- **`workspace.nextnumber`** — area `workspace` not admitted. The command reserves the next number in
  a series; its own description warns "unused allocations remain consumed." A number reserved at draft
  time persists even if the draft is rejected, so it is not safely replayable/undoable as a reviewed
  step. Refused as a step; a read-only "what would the next number be" tool would be the safe form.
- **`audit.deep`** — area `audit` not admitted. The handler calls `requireLiveDb` and launches
  `processDeepAuditInBackground` via `afterCommit`: a metered background job, not an overlay-draftable
  write. The effect guards refuse live/background operations at draft time. Refused as a step.
- **`integration.retryexception`** — area `integration` not admitted. `prepare` calls
  `retryQuarantinedSyncException`, which re-ingests the quarantined entity from the provider before
  the transaction; a provider call cannot run in the sandbox draft. Refused as a step.
- **`lease.capitalize`, `revenue.recognize`** — area `lease`/`revenue` not admitted **and** both set
  `defaultOperationId` (a legacy two-phase operation: a live job designs the step first). Two-phase
  flows cannot draft in the stage. Refused as a step.

## Prepare for admission (each needs AI #1 review before any line is added)

These are workspace-scoped, write only this workspace's rows, and have a truthful `preview`, but each
needs concrete preparatory work (area admission + the listed tests/guards) before AI #1 can consider
admitting it. None is admitted here.

- **`account.merge`** (area `account`; note only `chartaccount` is admitted, not `account`). High-risk
  merge: moves every record off the first account into the second and removes the first;
  `inverse() { return null }` ("this cannot be undone"). Preparation: refactor to draft inside the
  stage, high-risk individual two-step acceptance, an undo path, and worked-figure tests for the
  re-attribution in two currencies.
- **`dimensions.migrate`** (area `dimensions`). One-way rewrite of every entry line that names a
  dimension value as text to name its node id; `inverse() { return null }`; refuses closed periods.
  Preparation: area admission, atomic replay with conflict handling, financial tests, and either an
  undo path or an explicit one-way disclosure in the preview.
- **`workspace.applytemplate`** (area `workspace`, not in `EXTRA_STEPS`). Replaces a new workspace's
  chart or adds the template's missing accounts; `inverse() { return null }`. Preparation: area
  admission, per-command review, and an undo path for the account replacement.
- **`workspace.dimensionnodesmigrate`** (area `workspace`). Bulk node write via `saveNodeBatch` and
  clears the legacy `dimensionNodes` field (`FieldValue.delete()`). Preparation: area admission, a
  full before/after disclosure of every node written and the cleared field, and an undo path.
- **`workspace.importrecords`** (area `workspace`). Bulk import of up to 2000 customers/vendors/items/
  accounts; has an `inverse` → `workspace.undoimport`. Preparation: area admission, a complete
  before/after row-level preview, atomic replay, duplicate/conflict handling, and the paired undo.
- **`workspace.undoimport`** (area `workspace`). Removes the records an import created, keeping rows
  already in use; `inverse() { return null }`. Preparation: area admission (paired with
  `workspace.importrecords`), a truthful before/after of kept vs removed rows.
- **`numbering.update`** (area `numbering`). Workspace-scoped; the `preview` already shows current
  next, proposed next, highest used with the new prefix, and collision detection; has an `inverse`
  that reverts to `before`. Preparation: area admission and worked-figure/role tests for the numbering
  policy change (exact pre/post, transaction-safe dependency on the series).
- **`tax.file`** (area `tax`). Computes and keeps a dated tax return from the filed ledger;
  `inverse() { return null }`, preview `accounts: []`. Preparation: area admission, **worked-figure
  tests in two currencies**, and independent financial review of the filing computation before any
  admission.
- **`integration.dismissexception`** (area `integration`). Marks an open sync quarantine exception
  `ignored` (a workspace-row status change); `peopleOnly`, `inverse() { return null }`, truthful
  preview. Preparation: area admission and review — it is operator-facing (clearing a quarantine
  queue), so admission needs a clear before/after and the reason captured on the record.
  **Preparation evidence delivered** (AI #6, commit `f775cad8`, `src/tests/flo15-prepare-admission.test.ts`):
  the preview shows the quarantined record and its reason and writes nothing; applying marks it
  `ignored` with the actor, time and PII-scrubbed note; an already-resolved exception is refused with
  `ALREADY_RESOLVED`; a non-admin role is refused with `ROLE_REQUIRED`.
- **`workspace.savetemplate`** (area `workspace`). Captures the active chart as a reusable template
  (writes `customTemplates`); bounded, complete, truthful preview ("Only active accounts are kept."),
  `inverse() { return null }`. Preparation: area admission and review — the write is bounded and
  non-destructive to the books, so this is the closest candidate to admission, but it still needs
  AI #1's review and an area admission.
  **Preparation evidence delivered** (AI #6, commit `f775cad8`, `src/tests/flo15-prepare-admission.test.ts`):
  the preview is truthful and writes nothing; applying captures exactly the active (non-archived,
  `isActive !== false`) accounts into a `customTemplates` document and writes nothing to the books
  (the chart is unchanged); an empty chart is refused with `CONFLICT`; a non-admin role is refused
  with `ROLE_REQUIRED`.

## Convert to a read tool (not an accepted step)

These are read-only previews. The `read-only-candidate` rule is that a read-only preview needs an
appropriate read tool with role/workspace isolation, not an empty or misleading accepted step. They
should not be admitted as draft steps.

**Delivered as read tools** (AI #6, commit `dfd3843f`): both are now assistant read tools, always
offered first alongside the other reads, wired through `runReadTool` to the existing
`previewAccountMerge` / `previewSchedule` services, and whitelisted in `LIVE_READ_TOOLS` for the
server-owned live-assistant path. Neither is admitted as a draft step; `flo-allowed-commands.json` and
`stepCommandNames()` are unchanged. The merge preview keeps the service's `CLOSE_ROLES`
(owner/accountant) refusal; the schedule preview returns only the bounded period/subject/attachments
(no rendered body, nothing sent). Pinned by `src/tests/sandbox-merge-schedule-preview-reads.test.ts`.

- **`account.mergepreview`** (area `account`). A read-only "what would merging these accounts change"
  view. Provide as a read tool; do not admit as a step. **Done** — exposed as the `account_mergepreview`
  read tool.
- **`reportschedule.preview`** (area `reportschedule`). A read-only "show the email a schedule would
  send" view (nothing sent, nothing saved). Provide as a read tool; do not admit as a step. (The
  sibling `reportschedule.send` stays on the never list: it sends email outside the sandbox.)
  **Done** — exposed as the `reportschedule_preview` read tool.

## Notes for AI #1's review

- The door blocker for every candidate is mechanical and was verified against the live registry; the
  substantive concern was read from each command's own handler/prepare/preview/inverse. None of the
  "prepare" candidates was admitted, and `flo-allowed-commands.json` / `stepCommandNames()` are
  unchanged by this review.
- The two-phase/`defaultOperationId` commands (`lease.capitalize`, `revenue.recognize`) and the
  background/provider commands (`audit.deep`, `integration.retryexception`) are refused by the effect
  guards by design: a draft step runs under the `lf_sandbox` overlay role and cannot queue a live job
  or call a provider. Admitting them would need a different draft/accept contract, not a door change.
- Payroll (`payroll.*`, 7 commands) stays on its own high-risk area with worked-figure tests still to
  come; it is not part of this candidate set and no admission is proposed.
