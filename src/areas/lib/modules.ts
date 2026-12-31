/**
 * Modules (BB-07): simple until needed. One app that grows, never a "simple" and an "advanced"
 * version. A module is a set of screens a business may not need (payroll, fixed assets, loans…).
 * Turned off, its screens leave the menu and the page search; nothing is deleted, and turning it back
 * on shows everything again. A new workspace starts with the advanced modules off; a workspace made
 * before modules existed keeps everything on. Owners and accountants change them in
 * Settings → Modules (saved by the server, src/server/services/moduleService.ts).
 */

import {
  EXTENSION_MODULE_SPECS,
  extensionDependenciesProblem,
} from '../extensions/catalog';
import { appShared } from '../locales/areas/app-shared';

export interface ModuleDefinition {
  id: string;
  name: string;
  /** what it is for, in one sentence */
  about: string;
  /** the registry tabs (src/config/registry.tsx APP_TABS) it shows */
  tabs: string[];
}

const CORE_MODULES: ModuleDefinition[] = [
  { id: 'estimates', get name() { return appShared.t('modules.quotesSalesOrders'); }, get about() { return appShared.t('modules.quotesCustomerAcceptsBecomeOrders'); }, tabs: ['estimates', 'crm'] },
  { id: 'purchase-orders', get name() { return appShared.t('modules.purchaseOrders'); }, get about() { return appShared.t('modules.ordersVendorsGoodsReceivedThree'); }, tabs: ['purchase-orders'] },
  { id: 'payroll', get name() { return appShared.t('modules.payroll'); }, get about() { return appShared.t('modules.employeesPayRunsPayslipsTime'); }, tabs: ['payroll'] },
  { id: 'fixed-assets', get name() { return appShared.t('modules.fixedAssets'); }, get about() { return appShared.t('modules.assetRegisterDepreciationDisposalTransfers'); }, tabs: ['assets'] },
  { id: 'loans', get name() { return appShared.t('modules.loans'); }, get about() { return appShared.t('modules.loansTheirRepaymentSchedulePosted'); }, tabs: ['loans'] },
  { id: 'petty-cash', get name() { return appShared.t('modules.pettyCash'); }, get about() { return appShared.t('modules.cashBoxSpendingTopUps'); }, tabs: ['petty-cash'] },
  { id: 'intercompany', get name() { return appShared.t('modules.intercompany'); }, get about() { return appShared.t('modules.dealingsBetweenRelatedCompanies'); }, tabs: ['intercompany'] },
  { id: 'forecasting', get name() { return appShared.t('modules.forecasting'); }, get about() { return appShared.t('modules.cashFlowForecastsScenarios'); }, tabs: ['forecaster'] },
  { id: 'query-builder', get name() { return appShared.t('modules.queryBuilder'); }, get about() { return appShared.t('modules.searchesWrittenQueryLanguagePower'); }, tabs: ['query-builder'] },
  { id: 'inventory', get name() { return appShared.t('modules.stock'); }, get about() { return appShared.t('modules.itemsQuantitiesCostBoughtBills'); }, tabs: ['inventory'] },
  { id: 'projects', get name() { return appShared.t('modules.projects'); }, get about() { return appShared.t('modules.projectsTheirPipelineProfitability'); }, tabs: ['projects'] },
  { id: 'budgets', get name() { return appShared.t('modules.budgets'); }, get about() { return appShared.t('modules.budgetsAccountComparedWhatActually'); }, tabs: ['budgets'] },
];

const CORE_MODULE_IDS = new Set(CORE_MODULES.map(m => m.id));

const EXTENSION_MODULES: ModuleDefinition[] = EXTENSION_MODULE_SPECS
  .filter(spec => !CORE_MODULE_IDS.has(spec.id))
  .map(spec => ({
    id: spec.id,
    name: spec.name,
    about: spec.about,
    tabs: [...spec.tabs],
  }));

export const MODULES: ModuleDefinition[] = [...CORE_MODULES, ...EXTENSION_MODULES];

export type Modules = Record<string, boolean>;

/** What a new workspace starts with: the everyday screens on, the rest off until wanted. */
export const NEW_WORKSPACE_MODULES: Modules = {
  estimates: true,
  'purchase-orders': false,
  payroll: false,
  'fixed-assets': false,
  loans: false,
  'petty-cash': false,
  intercompany: false,
  forecasting: false,
  'query-builder': false,
  inventory: false,
  projects: false,
  budgets: false,
  ...Object.fromEntries(
    EXTENSION_MODULES.map(mod => {
      const spec = EXTENSION_MODULE_SPECS.find(s => s.id === mod.id);
      return [mod.id, spec?.defaultForNewWorkspace === true];
    }),
  ),
};

const BUSINESS_MODULE_EXTRAS: Record<string, string[]> = {
  retail: ['inventory', 'purchase-orders'],
  multi_brand_ecommerce: ['inventory', 'purchase-orders'],
  regional_distributor: ['inventory', 'purchase-orders'],
  manufacturing: ['inventory', 'purchase-orders'],
  hospitality: ['inventory', 'petty-cash'],
  logistics: ['fixed-assets'],
  import_export: ['inventory', 'purchase-orders'],
  subscription_box: ['inventory', 'purchase-orders'],
  automotive: ['inventory'],
  holding_company: ['intercompany', 'budgets'],
  construction: ['projects', 'purchase-orders', 'budgets'],
  service: ['projects'],
  creative: ['projects'],
  software_agency: ['projects'],
  realestate: ['projects', 'loans', 'fixed-assets'],
  nonprofit: ['projects', 'budgets'],
};

/** Starter modules for the chosen kinds of business together, keeping advanced modules off unless one of them needs it. */
export function modulesForBusiness(business: string | readonly string[] | undefined): Modules {
  const next: Modules = { ...NEW_WORKSPACE_MODULES };
  for (const businessType of typeof business === 'string' ? [business] : business || []) {
    for (const id of BUSINESS_MODULE_EXTRAS[businessType] || []) {
      if (id in next) next[id] = true;
    }
    for (const spec of EXTENSION_MODULE_SPECS) {
      if (spec.businessTypes?.includes(businessType as never) && spec.id in next) {
        next[spec.id] = true;
      }
    }
  }
  return next;
}

const BY_TAB = new Map(MODULES.flatMap(m => m.tabs.map(tab => [tab, m.id] as const)));

/** The module a menu tab belongs to, if any (tabs outside modules always show). */
export const moduleOfTab = (tabId: string | undefined) => (tabId ? BY_TAB.get(tabId) : undefined);

/** On unless the workspace turned it off (a workspace without settings has everything on). */
export const isModuleOn = (modules: Modules | undefined, id: string) => modules?.[id] !== false;

/** Why these module settings can't be saved, or null. */
export function modulesProblem(modules: unknown): string | null {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return appShared.t('modules.sendWhichModules');
  for (const [id, on] of Object.entries(modules as Record<string, unknown>)) {
    if (!MODULES.some(m => m.id === id)) return appShared.t('modules.thereNoModule', { id });
    if (typeof on !== 'boolean') return appShared.t('modules.sayWhetherTrueFalse', { id });
  }
  return extensionDependenciesProblem(modules as Record<string, boolean>);
}
