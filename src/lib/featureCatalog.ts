import { APP_TABS, REPORT_TABS_REGISTRY, SCREEN_TABS_REGISTRY, SETTINGS_TABS_REGISTRY } from '../config/registry';
import { pageIndex, type PageEntry } from '../config/pageIndex';
import { isModuleOn, moduleOfTab, type Modules } from './modules';
import { featureSearch } from '../locales/areas/featureSearch';
import { actionNeedsEdit, featureRoleCanEdit } from './featureActions';
import type { FeatureActionId, FeatureAreaId, FeatureAvailability, FeatureEntry } from './featureSearch';
import type { PinnedPage } from './pinnedPages';
import type { NewRecordType } from './recordLinks';
import { isLanguage, LANGUAGES, type Language } from '../locales/config';

export interface FeatureCatalogOptions {
  language?: string;
  developerMode?: boolean;
  modules?: Modules;
  isOwner?: boolean;
  role?: string | null;
}

function langOf(language?: string): Language {
  return isLanguage(language) ? language : 'en';
}

function text(id: string, language: string): string {
  const value = featureSearch.t(id as Parameters<typeof featureSearch.t>[0], undefined, langOf(language));
  return value === id ? '' : value;
}

function commaList(id: string, language: string): string[] {
  return text(id, language).split(/[,،]/).map(value => value.trim()).filter(Boolean);
}

export function featureAreaLabel(area: FeatureAreaId, language = 'en'): string {
  return text(`area.${area}`, language);
}

/** Logical business areas (P2.3). Reports and settings stay in their own areas. */
export function areaForPage(page: PinnedPage): FeatureAreaId {
  const tab = page.tab;
  if (tab === 'sales' || tab === 'estimates' || tab === 'payments') return 'sales';
  if (tab === 'purchases' || tab === 'purchase-orders') return 'purchases';
  if (tab === 'banking' || tab === 'reconciliation') return 'banking';
  if (tab === 'reports' || tab === 'charts' || tab === 'forecaster' || tab === 'budgets' || tab === 'projects' || tab === 'intelligence') return 'reports';
  if (tab === 'settings' || tab === 'support' || tab === 'help' || tab === 'glossary' || tab === 'vault' || tab === 'pricing' || tab === 'api-hub' || tab === 'system-command-center' || tab === 'data-health') return 'settings';
  if (tab === 'transactions' || tab === 'ledger' || tab === 'register' || tab === 'assets' || tab === 'credit-notes' || tab === 'intercompany' || tab === 'recurring' || tab === 'audit-trail' || tab === 'client-queries' || tab === 'tasks' || tab === 'time' || tab === 'month-end-close' || tab === 'fiscal-periods' || tab === 'query-builder' || tab === 'inbox' || tab === 'dashboard' || tab === 'copilot' || tab === 'practice' || tab === 'email-inbox') return 'accounting';
  return 'other';
}

export function featureIdForPage(page: PinnedPage): string {
  return `page:${page.tab}${page.sub ? `:${page.sub}` : ''}`;
}

const PAGE_SYNONYM_ID: Record<string, string> = {
  sales: 'page.sales.synonyms', estimates: 'page.estimates.synonyms', purchases: 'page.purchases.synonyms',
  inventory: 'page.inventory.synonyms', payroll: 'page.payroll.synonyms', assets: 'page.assets.synonyms',
  payments: 'page.payments.synonyms', 'month-end-close': 'page.month-end-close.synonyms',
  'purchase-orders': 'page.purchase-orders.synonyms', banking: 'page.banking.synonyms', reconciliation: 'page.reconciliation.synonyms',
  tasks: 'page.tasks.synonyms', time: 'page.time.synonyms', help: 'page.help.synonyms', support: 'page.support.synonyms',
  transactions: 'page.transactions.synonyms', reports: 'page.reports.synonyms', settings: 'page.settings.synonyms',
  customers: 'page.customers.synonyms', 'credit-notes': 'page.credit-notes.synonyms',
  dashboard: 'page.dashboard.synonyms', forecaster: 'page.forecaster.synonyms', ledger: 'page.ledger.synonyms',
  'audit-trail': 'page.audit-trail.synonyms', taxes: 'page.taxes.synonyms',
  currencies: 'page.currencies.synonyms', modules: 'page.modules.synonyms', team: 'page.team.synonyms',
  security: 'page.security.synonyms', billing: 'page.billing.synonyms', branding: 'page.branding.synonyms',
  numbering: 'page.numbering.synonyms', import: 'page.import.synonyms', export: 'page.export.synonyms',
  templates: 'page.templates.synonyms', alerts: 'page.alerts.synonyms',
};

function pageSynonyms(page: PinnedPage, _enLabel: string, _heLabel: string): Record<string, string[]> {
  const key = page.sub ? page.sub : page.tab;
  const id = PAGE_SYNONYM_ID[key];
  if (!id) return Object.fromEntries(LANGUAGES.map(language => [language, []])) as unknown as Record<Language, string[]>;
  return Object.fromEntries(LANGUAGES.map(language => [language, [...new Set(commaList(id, language))]])) as Record<Language, string[]>;
}

function pageAvailability(entry: PageEntry, opts: FeatureCatalogOptions): FeatureAvailability {
  if (entry.disabledModuleId) return 'module-off';
  const tab = entry.page.tab;
  const registered = (APP_TABS as ReadonlyArray<{ id: string; requiresOwner?: boolean; developerOnly?: boolean }>).find(t => t.id === tab);
  if (registered?.developerOnly && !opts.developerMode) return 'developer-only';
  if (registered?.requiresOwner && !opts.isOwner) return 'permission-limited';
  return 'available';
}

function pageToFeature(entry: PageEntry, language: string, opts: FeatureCatalogOptions): FeatureEntry {
  const availability = pageAvailability(entry, opts);
  const labels = Object.fromEntries(LANGUAGES.map(language => [language, pageLabelIn(entry, language)])) as Record<Language, string>;
  const guidancePage: PinnedPage | undefined =
    availability === 'module-off' ? { tab: 'settings', sub: 'modules' }
      : availability === 'developer-only' ? { tab: 'settings', sub: 'developer' }
        : undefined;
  return {
    id: entry.disabledModuleId ? `module:${entry.disabledModuleId}` : featureIdForPage(entry.page),
    kind: 'page',
    area: areaForPage(entry.page),
    labels,
    descriptions: Object.fromEntries(LANGUAGES.map(language => [language, ''])) as Record<Language, string>,
    synonyms: pageSynonyms(entry.page, labels.en, labels.he),
    keywords: entry.keywords,
    page: availability === 'available' || entry.disabledModuleId ? entry.page : (entry.page.tab === 'settings' ? entry.page : undefined),
    availability,
    disabledModuleId: entry.disabledModuleId,
    guidancePage,
  };
}

function pageLabelIn(entry: PageEntry, language: string): string {
  // pageIndex labels come from the registry (both languages); settings/report entries already carry
  // the requested language, so rebuild the other language from the registry when it differs.
  if (entry.disabledModuleId) return entry.label;
  if (entry.page.tab === 'reports' && entry.page.sub) {
    const report = (REPORT_TABS_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string> }>).find(r => r.id === entry.page.sub);
    const name = report?.label[language] || report?.label.en;
    if (name) return `${text('page.reportPrefix', 'en')}: ${name}`;
  }
  if (entry.page.tab === 'settings' && entry.page.sub) {
    const setting = (SETTINGS_TABS_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string> }>).find(s => s.id === entry.page.sub);
    const name = setting?.label[language] || setting?.label.en;
    if (name) return `${text('page.settingsPrefix', 'en')}: ${name}`;
  }
  const tab = (APP_TABS as ReadonlyArray<{ id: string; label: Record<string, string> }>).find(t => t.id === entry.page.tab)
    || (SCREEN_TABS_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string> }>).find(t => t.id === entry.page.tab);
  return tab?.label[language] || tab?.label.en || entry.label;
}

interface ActionSpec {
  id: FeatureActionId;
  kind: 'action' | 'page';
  area: FeatureAreaId;
  record?: NewRecordType;
  page?: PinnedPage;
  needsEdit?: boolean;
  needsOwner?: boolean;
  moduleId?: string;
}

const ACTION_SPECS: readonly ActionSpec[] = [
  { id: 'newInvoice', kind: 'action', area: 'sales', record: 'invoice', needsEdit: true },
  { id: 'newBill', kind: 'action', area: 'purchases', record: 'bill', needsEdit: true },
  { id: 'newBills', kind: 'action', area: 'purchases', record: 'bill', needsEdit: true },
  { id: 'newCustomer', kind: 'action', area: 'sales', record: 'customer', needsEdit: true },
  { id: 'newVendor', kind: 'action', area: 'purchases', record: 'vendor', needsEdit: true },
  { id: 'journalEntry', kind: 'action', area: 'accounting', record: 'journalEntry', needsEdit: true },
  { id: 'recordExpense', kind: 'action', area: 'accounting', needsEdit: true },
  { id: 'importBank', kind: 'action', area: 'banking', needsEdit: true },
  { id: 'reconcile', kind: 'page', area: 'banking', page: { tab: 'reconciliation' } },
  { id: 'estimateToInvoice', kind: 'page', area: 'sales', page: { tab: 'estimates' }, moduleId: 'estimates' },
  { id: 'bringBooks', kind: 'action', area: 'accounting', needsEdit: true },
  { id: 'severalCompanies', kind: 'page', area: 'settings', page: { tab: 'settings', sub: 'groups' } },
  { id: 'whoOwesMe', kind: 'page', area: 'sales', page: { tab: 'reports', sub: 'ar-aging' } },
  { id: 'whoDoIOwe', kind: 'page', area: 'purchases', page: { tab: 'reports', sub: 'ap-aging' } },
];

function actionAvailability(spec: ActionSpec, opts: FeatureCatalogOptions): FeatureAvailability {
  if (spec.needsOwner && !opts.isOwner) return 'permission-limited';
  if (spec.needsEdit && !featureRoleCanEdit(opts.role)) return 'permission-limited';
  if (spec.moduleId && !isModuleOn(opts.modules, spec.moduleId)) return 'module-off';
  if (spec.page) {
    const moduleId = moduleOfTab(spec.page.tab);
    if (moduleId && !isModuleOn(opts.modules, moduleId)) return 'module-off';
  }
  if (spec.record) {
    const tab = spec.record === 'invoice' ? 'sales' : spec.record === 'bill' ? 'purchases' : spec.record === 'customer' ? 'sales' : spec.record === 'vendor' ? 'purchases' : 'ledger';
    const moduleId = moduleOfTab(tab);
    if (moduleId && !isModuleOn(opts.modules, moduleId)) return 'module-off';
  }
  return 'available';
}

function actionToFeature(spec: ActionSpec, language: string, opts: FeatureCatalogOptions): FeatureEntry {
  const key = `feature.${spec.id}`;
  const availability = actionAvailability(spec, opts);
  const labels = Object.fromEntries(LANGUAGES.map(language => [language, text(`${key}.name`, language)])) as Record<Language, string>;
  const descriptions = Object.fromEntries(LANGUAGES.map(language => [language, text(`${key}.description`, language)])) as Record<Language, string>;
  const synonyms = Object.fromEntries(LANGUAGES.map(language => [language, commaList(`${key}.synonyms`, language)])) as Record<Language, string[]>;
  const guidancePage: PinnedPage | undefined =
    availability === 'module-off' ? { tab: 'settings', sub: 'modules' }
      : availability === 'permission-limited' && spec.needsOwner ? { tab: 'settings', sub: 'groups' } : undefined;
  return {
    id: `action:${spec.id}`,
    kind: spec.kind === 'page' ? 'page' : 'action',
    area: spec.area,
    labels,
    descriptions,
    synonyms,
    keywords: `${spec.id} ${LANGUAGES.map(language => text(`${key}.name`, language)).join(' ')}`,
    page: availability === 'available' ? spec.page : undefined,
    actionId: spec.id,
    availability,
    disabledModuleId: spec.moduleId,
    guidancePage,
  };
}

/**
 * The one customer-facing feature catalog (P2.2/P2.3): pages, reports, settings and the main jobs
 * derived from the existing registries and the text table. No separate list of destinations.
 */
export function featureCatalog(opts: FeatureCatalogOptions = {}): FeatureEntry[] {
  const language = opts.language || 'en';
  const pages = pageIndex(language, { developerMode: opts.developerMode, modules: opts.modules, isAdmin: opts.isOwner });
  const byId = new Map<string, FeatureEntry>();
  for (const entry of pages) {
    const feature = pageToFeature(entry, language, opts);
    // A disabled module page from pageIndex already points to Settings → Modules.
    if (feature.availability === 'module-off' && entry.disabledModuleId) {
      feature.page = entry.page;
      feature.guidancePage = entry.page;
      feature.keywords = `${feature.keywords || ''} ${entry.disabledModuleId} ${entry.label}`;
    }
    byId.set(feature.id, feature);
  }
  // Owner-only and developer-only screens are omitted from pageIndex when not allowed. List them as
  // explainable unavailable entries instead of pretending they do not exist (P2.9).
  for (const tab of SCREEN_TABS_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string>; requiresOwner?: boolean; developerOnly?: boolean }>) {
    if (tab.id === 'accept-invite') continue;
    const id = featureIdForPage({ tab: tab.id });
    if (byId.has(id)) continue;
    const isOwnerOnly = Boolean(tab.requiresOwner && !opts.isOwner);
    const isDeveloperOnly = Boolean(tab.developerOnly && !opts.developerMode);
    if (!isOwnerOnly && !isDeveloperOnly) continue;
    const availability: FeatureAvailability = isOwnerOnly ? 'permission-limited' : 'developer-only';
    byId.set(id, {
      id,
      kind: 'page',
      area: areaForPage({ tab: tab.id }),
      labels: Object.fromEntries(LANGUAGES.map(language => [language, tab.label[language] || tab.label.en || tab.id])) as Record<Language, string>,
      descriptions: Object.fromEntries(LANGUAGES.map(language => [language, ''])) as Record<Language, string>,
      synonyms: Object.fromEntries(LANGUAGES.map(language => [language, []])) as unknown as Record<Language, string[]>,
      availability,
      guidancePage: availability === 'developer-only' ? { tab: 'settings', sub: 'developer' } : undefined,
    });
  }
  for (const spec of ACTION_SPECS) {
    const feature = actionToFeature(spec, language, opts);
    if (spec.id === 'recordExpense' && feature.availability === 'permission-limited') {
      // shown as permission-limited; the click check explains it
    }
    byId.set(feature.id, feature);
  }
  return [...byId.values()];
}

export { actionNeedsEdit };
