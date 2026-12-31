/** Presentation only. Never permissions, module settings, or route availability. */
import { menuRows } from '../locales/both/menu';
// #1333 P0.1: estimates is an everyday Sales tool (enabled by default in src/lib/modules.ts), not a
// Pro-mode extra: a tester who quotes prices could not find it. Module/permission gates still apply.
export const DAILY_TOOL_IDS = ['dashboard', 'inbox', 'copilot', 'sales', 'estimates', 'purchases', 'banking', 'reports', 'settings'] as const;
const RELEVANT: Record<string, string[]> = {
  inventory: ['retail', 'manufacturing', 'manufacturing_multi', 'construction', 'agriculture', 'hospitality', 'subscription_box', 'import_export', 'franchise'],
  projects: ['service', 'creative', 'software_agency', 'construction', 'realestate', 'nonprofit'],
  'purchase-orders': ['retail', 'construction', 'manufacturing', 'manufacturing_multi', 'import_export', 'agriculture', 'hospitality'],
  time: ['service', 'creative', 'software_agency', 'construction'],
  intercompany: ['holding_company', 'manufacturing_multi', 'private_equity', 'franchise'],
  consolidation: ['holding_company', 'manufacturing_multi', 'private_equity', 'franchise'],
  payroll: ['service', 'retail', 'construction', 'manufacturing', 'manufacturing_multi', 'hospitality', 'nonprofit', 'healthcare', 'logistics', 'software_agency'],
};

/** '*' means useful across business types; unrecognized/legacy types keep all Pro recommendations. */
export function navigationFor(id: string): { isAdvanced: boolean; businessTypes: string[] } {
  return { isAdvanced: !DAILY_TOOL_IDS.some(daily => daily === id), businessTypes: RELEVANT[id] || ['*'] };
}

export const DAILY_TOOL_LABELS: Record<string, Record<string, string>> = {
  dashboard: menuRows['businessNavigation.dashboard'], inbox: menuRows['businessNavigation.inbox'],
  copilot: menuRows['businessNavigation.copilot'],
  sales: menuRows['businessNavigation.sales'], estimates: menuRows['businessNavigation.estimates'], purchases: menuRows['businessNavigation.purchases'],
  banking: menuRows['businessNavigation.banking'], reports: menuRows['businessNavigation.reports'], settings: menuRows['businessNavigation.settings'],
};
