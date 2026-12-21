# 15+ entity group dashboard (#1319)

_Status: read-only service, route and screen, plus person-scoped bulk close-status and close commands. No second accounting engine._

## What it does

`src/server/services/groupDashboardService.ts` builds a dashboard for one group of books from the
existing `groupSummary()` in `src/server/reports/groupReport.ts` — the same access checks,
translation rules, associates/ownership treatment, eliminations, intercompany matching and
`notIncluded` count. It adds:

- each member's entity-profile identity from the workspace's stored `entityProfiles.books`
  (legal name, tax ids, jurisdiction, parent company workspace id, label-profile count). Logos and
  other bytes are deliberately dropped;
- a dashboard bound of **50 entities** (`GROUP_DASHBOARD_MAX_ENTITIES`), covering 15+ entity
  groups; 51 or more is refused with a clear message to use Group Summary or remove members;
- each member workspace's close status for the dashboard month (`Closed`, `Soft-closed`,
  `Partly open`, `Open`, or `Some worlds closed` when only Path B world locks closed the month),
  read from the same lock fields and `monthCloseState` the close itself uses. `closedThrough` is
  the latest lock among the whole book and any per-world locks;
- a summary of intercompany matched/unmatched counts, eliminations, excluded/not-open members and
  warnings (not included, no single-currency total, unmatched intercompany, unbalanced member).

## Bulk cross-workspace operations

`src/server/services/groupBulkService.ts`, exposed as person-scoped commands in
`src/server/commands/groups.ts`:

- `groups.closestatus` (`{ groupId, month }`) — read each member's close state for the month and
  whether the caller can close it. Members the caller cannot open have `state: null`, empty name
  and reason `not_open`; names stay hidden. Refuses a group the caller cannot read.
- `groups.closeperiod` (`{ groupId, month, mode, workspaceIds? }`) — soft- or hard-close the
  month across the selected member workspaces (or all when `workspaceIds` is omitted). Each
  workspace goes through the same `closePeriod` checks as a single close: close role in that
  workspace, that workspace's drafts and locks, an idempotent transaction, and its own
  `PERIOD_CLOSED` audit row. Refusals are reported per workspace (`ROLE_REQUIRED`, `CONFLICT`,
  `NOT_IN_GROUP`, etc.) and never silently change a different workspace. A caller who is not a
  member or close-role holder in a workspace gets that workspace refused; they cannot bypass it.
- Each member closes in its own database transaction (the authoritative `closePeriod` reads,
  checks and writes that workspace atomically); a batch is not one all-or-nothing transaction
  across workspaces. Expected per-workspace refusals are reported without aborting the others.

## Access and limits

- Group dashboard access is the group's existing read rule (owner or shared-with person) and each
  member book is read only if the caller can open it; members the caller cannot open stay out and
  are counted. A group with a parent refuses missing members exactly as Group Summary does
  (through `groupSummary`).
- API-key callers are refused (a group spans books), matching the Group Summary route.
- The 50-entity bound counts the stored group members before reading any member book, so a hidden
  member cannot silently bypass the limit. Larger groups still use Group Summary.
- The route accepts optional `reportCurrency` and `rates` (same shape as Group Summary); missing
  translation rates are refused rather than guessed.

## Integration

- Route: `src/server/routes/groupDashboardRoutes.ts` exports `registerGroupDashboardRoutes(app)`.
  Mount it with `apiAuthenticate` handling inside the handler as written:
  `registerGroupDashboardRoutes(app)` before/alongside the workspace routes. The route is
  `GET /api/v1/reports/group-dashboard?groupId=&startDate=&endDate=&reportCurrency=&rates=`.
- Screen: `src/components/reporting/GroupDashboardView.tsx` (default export). It loads the user's
  groups from `/api/v1/account/groups`, then calls the dashboard route and shows the entity table
  (up to 50), close status, group total, eliminations, intercompany status and warnings. It has no
  write controls.

## Tests

`src/tests/group-dashboard.test.tsx`: 50-entity bound (15, 20 and 50 pass; 51 refused); a 20-entity
proof mapping preserves all 20 members, totals, eliminations, profiles, warnings and per-workspace
close status (including a Path B per-world lock showing as `Some worlds closed`); logo bytes are
dropped; the component renders all 20 entities, close status, the total and the read-only notice.

`src/tests/multi-entity-close-lock.test.ts`: an 18-workspace group proves the close-status view,
batch close (14 close, 4 refused: non-member, bookkeeper role, trapped draft, already closed),
per-workspace audit rows, selected subsets, non-member refusal and stranger refusal.
