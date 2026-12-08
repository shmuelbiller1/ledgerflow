# FLO-15: systematic command triage

This is the AI #6 working assessment for PR #1262, not independent security approval or a proven maximum. At this branch revision the registry contains 248 commands: 140 admitted by the sandbox boundary, 108 excluded. The machine-checked, exhaustive, mutually exclusive list of all excluded commands and their current category is [`docs/security/flo-command-inventory.json`](../security/flo-command-inventory.json); the admitted list is [`docs/security/flo-allowed-commands.json`](../security/flo-allowed-commands.json). `flo-tool-boundary.test.ts` makes registry or admission drift fail until the inventory is updated on purpose. A "candidate" is **not** a promise that it is safe to admit unchanged.

## What an admission requires

1. The handler, preparation, side effects and audit must use the sandbox's staged transaction and the real acceptance transaction; any provider call, independent transaction or escaped callback stays refused. The person, role, workspace, current record, changed dependencies and current policy must be checked again at acceptance.
2. The preview must expose the actual consequences, including old and new values, deletions, omissions, evictions, a post or external delivery. Replaying a different outcome forces renewed review; a step must not accept hidden changes.
3. A database-backed test must show draft-only behavior, the reviewed result on acceptance, refusal of unauthorized/cross-workspace attempts, and stale-state/rollback cases. Financial or payroll work also needs independent worked figures, posting/period and high-risk/two-step confirmation tests. A tool's public command schema or a normal risk label is not evidence of sandbox safety.
4. The explicit never list (access, credentials, account/sign-in, sharing, audit tampering, memory, unlock, destructive delete/restore and external links) is not a target for expansion. Broad commands may only be made available with a strictly enforced, documented subset and a matching assistant schema. AI #1 independently reviews every new admission and every subset exception.

## Grouped next work

- **Protected exclusions**: identity, role/membership/sharing, keys/sign-in, audit, memory, destructive operations, period unlock, provider links/webhooks, external communication, person-scoped and cross-book actions remain out. No numeric target overrides those boundaries.
- **Transactional candidates**: branding/profile writes, reusable templates and saved-map restores need a transaction-safe overlay path, bounded disclosure of replacement/eviction, scope checks and acceptance tests. Quarantine dismissal can hide a sync failure and needs special risk/visibility review; retry performs re-ingestion and stays out. None is enabled by this assessment.
- **Questions**: `query.close` alone is admitted, with the question and status in review and the original service's asker/role checks; ask/reply send post-commit notifications and require an explicit effect-intent design and exact message preview before consideration.
- **Workspace settings / dimensions**: only workspace name, default payment-term days and non-deleting report notes are allowed through `workspace.settings`; only creating an active non-consignment value on an existing axis is allowed through `workspace.dimensionnode`. The server and the offered schemas enforce these restrictions. Approval, currency, tax, schedules, inventory/consignment, axis replacement, bulk migration, updates and every other field remain refused. More work would require exact pre/post disclosure, cross-workspace and dependency tests, and attribution/stock review.
- **Financial / bulk / payroll**: budget control, standard costing, opening balances, number reservation, tax filing, chart replacement/import/undo, dimension migration and payroll have accounting, destructive or irreversible consequences. Keep excluded until high-risk confirmation, detailed previews and independent worked-figure and conflict tests are complete; preserve the never list.
- **Read-only previews**: `account.mergepreview` and `reportschedule.preview` should be examined as read tools, not counted as useful changes when accepted steps would show no result.

The current count is a tested increment, not the maximum possible. Reviewers should inspect [`sandboxStepCommands.ts`](../../src/server/commands/sandboxStepCommands.ts), the individual PostgreSQL tests and the source handlers in addition to the inventory. Last reviewed PR feedback on stages is addressed by showing **both** old and replacement stage lists even for partial or empty input; saved-layout preview now discloses replacement and cap eviction. Both use the actual staged handler result and are rechecked at acceptance.

### Evidence for the next decisions

| Candidate(s) | Source evidence and unresolved issue |
| --- | --- |
| `workspace.branding`, `workspace.brandingprofiles` | `workspaceHousekeeping.ts` writes branding through `ctx.db` rather than the supplied transaction; profiles start their own transaction and can replace/delete the whole map. Refactor and test the actual command path before Flo admission. |
| `workspace.savetemplate` | `workspaceAdmin.ts` reads its chart via `ctx.db` outside the passed transaction; the snapshot contents and any replacement need full review and race tests. |
| `workspace.restoremaps` | `importMaps.ts` is an inverse that replaces the entire saved map. An ordinary save now discloses replacement and eviction; exposing the restore requires equivalent exact disclosure for arbitrary map input and its losses. |
| `integration.dismissexception`, `integration.retryexception` | `integrations.ts` and `syncQuarantine.ts`: dismissal hides a quarantined source record, retry re-ingests it; both need an operator-visible consequence and sandbox/secret boundary review. |
| `workspace.budgetcontrol` | `budgetControl.ts` changes future posting policy from `ctx.workspace`, including to `off`; this controls enforcement, not just a descriptive preference. Verify draft/replay context freshness, owner-only authorization, explicit weakening disclosure and escalation policy independently before admission. |
| `query.ask`, `query.reply` | `clientQueries.ts` and `clientQueryService.ts` schedule notifications after commit; sandbox effects currently reject unsupported callbacks. Closing is separate and does not notify. |
| `account.mergepreview`, `reportschedule.preview` | `workspaceHousekeeping.ts` implements these as preview/read paths; investigate scoped read tools, not acceptance that does nothing. |
| `lease.capitalize`, `revenue.recognize`, `audit.deep` | Their command metadata uses operation/two-phase or background work (`defaultOperationId` and handler implementations). Verify the real operation path and effects instead of assuming the preview is replayable. |
| `savedlist.facts` | `factSources.ts` can configure sources outside the books; it requires a separate outbound-data/privacy review. |

AI #4 merge follow-up: `inventory.consignmentmove` is the additional protected stock exclusion; no consignment mutation was admitted by merging the two branches.

AI #4 integration follow-up: all three Gmail connection commands remain protected external exclusions; no provider-link action is admitted to Flo.
