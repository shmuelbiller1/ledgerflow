# 15-entity group dashboard (#1319)

_Status: read-only service, route and screen. No second accounting engine and no writes._

## What it does

`src/server/services/groupDashboardService.ts` builds a dashboard for one group of books from the
existing `groupSummary()` in `src/server/reports/groupReport.ts` — the same access checks,
translation rules, associates/ownership treatment, eliminations, intercompany matching and
`notIncluded` count. It adds:

- each member's entity-profile identity from the workspace's stored `entityProfiles.books`
  (legal name, tax ids, jurisdiction, parent company workspace id, label-profile count). Logos and
  other bytes are deliberately dropped;
- a dashboard bound of **15 entities** (`GROUP_DASHBOARD_MAX_ENTITIES`); 16 or more is refused
  with a clear message to use Group Summary or remove members;
- a summary of intercompany matched/unmatched counts, eliminations, excluded/not-open members and
  warnings (not included, no single-currency total, unmatched intercompany, unbalanced member).

## Access and limits

- Group dashboard access is the group's existing read rule (owner or shared-with person) and each
  member book is read only if the caller can open it; members the caller cannot open stay out and
  are counted. A group with a parent refuses missing members exactly as Group Summary does
  (through `groupSummary`).
- API-key callers are refused (a group spans books), matching the Group Summary route.
- The 15-entity bound counts the stored group members before reading any member book, so a hidden
  member cannot silently bypass the limit. Groups up to 15 still use the normal Group Summary for
  larger groups.
- The route accepts optional `reportCurrency` and `rates` (same shape as Group Summary); missing
  translation rates are refused rather than guessed.

## Integration

- Route: `src/server/routes/groupDashboardRoutes.ts` exports `registerGroupDashboardRoutes(app)`.
  Mount it with `apiAuthenticate` handling inside the handler as written:
  `registerGroupDashboardRoutes(app)` before/alongside the workspace routes. The route is
  `GET /api/v1/reports/group-dashboard?groupId=&startDate=&endDate=&reportCurrency=&rates=`.
- Screen: `src/components/reporting/GroupDashboardView.tsx` (default export). It loads the user's
  groups from `/api/v1/account/groups`, then calls the dashboard route and shows the 15-entity
  table, group total, eliminations, intercompany status and warnings. It can be mounted in a tab
  or settings section; it has no write controls.

## Tests

`src/tests/group-dashboard.test.tsx`: 15-entity bound and 16 refusal; mapping preserves all 15
members, totals, eliminations, profiles and warnings; logo bytes are dropped; component renders
all 15 entities and the read-only notice.
