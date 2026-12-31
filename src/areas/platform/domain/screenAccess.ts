/**
 * Lightweight page-access metadata for the initial app entry: tab IDs and their access flags,
 * without loading the screen registry, icons and screen help text. `hash-access.test.tsx`
 * checks this index against `SCREEN_TABS_REGISTRY` and `moduleOfTab` so it cannot drift.
 */
export const SCREEN_ACCESS_IDS: readonly string[] = (
  'dashboard inbox email-inbox practice copilot transactions credit-notes assets register ledger intercompany recurring query-builder ' +
  'banking audit-trail client-queries tasks reconciliation month-end-close fiscal-periods sales estimates payments time ' +
  'purchases purchase-orders inventory loans petty-cash payroll reports charts forecaster budgets projects intelligence ' +
  'settings data-health support help glossary vault pricing api-hub system-command-center architecture audit time-machine ' +
  'ask sandbox-review magic taxes consolidation accept-invite general-ledger statement tax-liability accountant-queue crm'
).split(' ');

export const OWNER_ONLY_SCREEN_IDS = new Set<string>(['system-command-center']);
export const DEVELOPER_ONLY_SCREEN_IDS = new Set<string>();

/** Tab ID → module ID, matching `moduleOfTab` in `src/lib/modules.ts`. */
export const SCREEN_MODULE_TABS: Readonly<Record<string, string>> = {
  estimates: 'estimates', crm: 'estimates', 'purchase-orders': 'purchase-orders', payroll: 'payroll', assets: 'fixed-assets', loans: 'loans',
  'petty-cash': 'petty-cash', intercompany: 'intercompany', forecaster: 'forecasting', 'query-builder': 'query-builder',
  inventory: 'inventory', projects: 'projects', budgets: 'budgets',
};
