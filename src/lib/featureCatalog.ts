import { APP_TABS, REPORT_TABS_REGISTRY, SCREEN_TABS_REGISTRY, SETTINGS_TABS_REGISTRY } from '../config/registry';
import { pageIndex, type PageEntry } from '../config/pageIndex';
import { isModuleOn, MODULES, moduleOfTab, type Modules } from './modules';
import { featureSearch } from '../locales/areas/featureSearch';
import { actionNeedsEdit, featureRoleCanEdit } from './featureActions';
import type {
  FeatureActionId,
  FeatureAreaId,
  FeatureAvailability,
  FeatureAvailabilityReason,
  FeatureEntry,
  FeaturePermissions,
} from './featureSearch';
import type { PinnedPage } from './pinnedPages';
import type { NewRecordType } from './recordLinks';
import { isLanguage, LANGUAGES, type Language } from '../locales/config';

export interface FeatureCatalogOptions {
  language?: string;
  developerMode?: boolean;
  modules?: Modules;
  isOwner?: boolean;
  role?: string | null;
  /** When set, advanced tools that suit other kinds of business are marked `business-type` (P2.2). */
  businessType?: string;
}

interface ScreenRecord {
  id: string;
  label: Record<string, string>;
  help?: string;
  helpHe?: string;
  requiresOwner?: boolean;
  developerOnly?: boolean;
  isAdvanced?: boolean;
  businessTypes?: readonly string[];
}

const MAIN_TABS = APP_TABS as ReadonlyArray<ScreenRecord>;
const SCREEN_TABS = SCREEN_TABS_REGISTRY as ReadonlyArray<ScreenRecord>;
const REPORT_TABS = REPORT_TABS_REGISTRY as ReadonlyArray<ScreenRecord>;
const SETTINGS_TABS = SETTINGS_TABS_REGISTRY as ReadonlyArray<ScreenRecord>;
const screenById = new Map<string, ScreenRecord>([...SCREEN_TABS, ...MAIN_TABS].map(tab => [tab.id, tab]));
const reportById = new Map(REPORT_TABS.map(tab => [tab.id, tab]));
const settingById = new Map(SETTINGS_TABS.map(tab => [tab.id, tab]));

const CAN_EDIT_ROLES: readonly string[] = ['owner', 'accountant', 'bookkeeper'];

/** The first sentence of a screen help paragraph: one plain line that says what the screen does. */
function oneLine(paragraph: string | undefined): string {
  const value = (paragraph || '').trim();
  if (!value) return '';
  const match = value.match(/^.*?[.!?](?=\s|$)/);
  return (match ? match[0] : value).trim();
}

function screenRecordFor(page: PinnedPage): ScreenRecord | undefined {
  if (page.tab === 'reports' && page.sub) return reportById.get(page.sub);
  if (page.tab === 'settings' && page.sub) return settingById.get(page.sub);
  return screenById.get(page.tab);
}

function descriptionsForRecord(record: ScreenRecord | undefined): Record<string, string> {
  return { en: oneLine(record?.help), he: oneLine(record?.helpHe) };
}

function uniqueTerms(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function tabPermissions(tab: ScreenRecord | undefined): FeaturePermissions {
  const ownerOnly = Boolean(tab?.requiresOwner);
  return {
    roles: ownerOnly ? ['owner'] : null,
    ownerOnly,
    developerOnly: Boolean(tab?.developerOnly),
    needsEdit: false,
    businessTypes: tab?.businessTypes?.length ? [...tab.businessTypes] : ['*'],
  };
}

/** Permissions for a switched-off module come from its tabs, not from the fact that it is off. */
function modulePermissions(tabs: ReadonlyArray<ScreenRecord>): FeaturePermissions {
  const ownerOnly = tabs.length > 0 && tabs.every(tab => Boolean(tab.requiresOwner));
  const developerOnly = tabs.length > 0 && tabs.every(tab => Boolean(tab.developerOnly));
  const types = new Set<string>();
  for (const tab of tabs) for (const type of tab.businessTypes || []) types.add(type);
  return {
    roles: ownerOnly ? ['owner'] : null,
    ownerOnly,
    developerOnly,
    needsEdit: false,
    businessTypes: types.size === 0 || types.has('*') ? ['*'] : [...types],
  };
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
  if (tab === 'transactions' || tab === 'ledger' || tab === 'register' || tab === 'assets' || tab === 'credit-notes' || tab === 'intercompany' || tab === 'recurring' || tab === 'audit-trail' || tab === 'client-queries' || tab === 'tasks' || tab === 'time' || tab === 'month-end-close' || tab === 'fiscal-periods' || tab === 'query-builder' || tab === 'inbox' || tab === 'dashboard' || tab === 'copilot' || tab === 'practice') return 'accounting';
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

function pageSynonyms(page: PinnedPage, labels: Record<string, string>): Record<string, string[]> {
  const key = page.sub ? page.sub : page.tab;
  const id = PAGE_SYNONYM_ID[key];
  return Object.fromEntries(LANGUAGES.map(language => {
    const prefix = page.tab === 'reports' && page.sub ? `${text('page.reportPrefix', language)}: `
      : page.tab === 'settings' && page.sub ? `${text('page.settingsPrefix', language)}: ` : '';
    const label = labels[language] || labels.en || '';
    const bare = prefix && label.startsWith(prefix) ? label.slice(prefix.length) : label;
    const curated = id ? commaList(id, language) : [];
    // Pages without curated rows still carry their own name as a search term, in both languages.
    return [language, uniqueTerms([...curated, bare])];
  })) as Record<string, string[]>;
}

function pageAvailability(entry: PageEntry, opts: FeatureCatalogOptions): FeatureAvailability {
  if (entry.disabledModuleId) return 'module-off';
  const registered = MAIN_TABS.find(t => t.id === entry.page.tab);
  if (registered?.developerOnly && !opts.developerMode) return 'developer-only';
  if (registered?.requiresOwner && !opts.isOwner) return 'permission-limited';
  if (opts.businessType && registered?.isAdvanced) {
    const types = registered.businessTypes;
    if (types && types.length > 0 && !types.includes('*') && !types.includes(opts.businessType)) return 'business-type';
  }
  return 'available';
}

function availabilityReasonFor(
  entry: PageEntry,
  availability: FeatureAvailability,
  registered: ScreenRecord | undefined,
): FeatureAvailabilityReason | null {
  if (availability === 'module-off') return { code: 'module-disabled', moduleId: entry.disabledModuleId, guidancePage: { tab: 'settings', sub: 'modules' } };
  if (availability === 'developer-only') return { code: 'developer-only', guidancePage: { tab: 'settings', sub: 'developer' } };
  if (availability === 'permission-limited') return { code: 'role-missing', requiredRoles: ['owner'] };
  if (availability === 'business-type') return { code: 'business-type', businessTypes: registered?.businessTypes ? [...registered.businessTypes] : [] };
  return null;
}

/** A switched-off module stays in the catalog as an entry that explains where to turn it on. */
function disabledModuleFeature(entry: PageEntry): FeatureEntry {
  const moduleId = entry.disabledModuleId || '';
  const mod = MODULES.find(m => m.id === moduleId);
  const tabs = MAIN_TABS.filter(t => mod?.tabs.includes(t.id));
  const labels = Object.fromEntries(LANGUAGES.map(language => {
    const tabNames = tabs.map(t => t.label[language] || t.label.en).join(' ');
    const name = tabNames || text(`module.${moduleId}.name`, language) || mod?.name || moduleId;
    const off = text('search.moduleOff', language);
    return [language, off ? `${name} — ${off}` : name];
  })) as Record<string, string>;
  const descriptions = Object.fromEntries(LANGUAGES.map(language => {
    const help = tabs.map(t => oneLine(language === 'he' ? t.helpHe : t.help)).find(Boolean);
    return [language, help || text(`module.${moduleId}.description`, language) || mod?.about || ''];
  })) as Record<string, string>;
  const synonyms = Object.fromEntries(LANGUAGES.map(language => [language, uniqueTerms([
    ...tabs.map(t => t.label[language] || ''),
    text(`module.${moduleId}.name`, language),
    moduleId.replace(/-/g, ' '),
  ])])) as Record<string, string[]>;
  const guidancePage: PinnedPage = { tab: 'settings', sub: 'modules' };
  return {
    id: `module:${moduleId}`,
    kind: 'page',
    area: 'settings',
    labels,
    descriptions,
    synonyms,
    keywords: `${entry.keywords || ''} ${moduleId} ${labels.en}`,
    page: entry.page,
    availability: 'module-off',
    availabilityReason: { code: 'module-disabled', moduleId, guidancePage },
    permissions: modulePermissions(tabs),
    disabledModuleId: moduleId,
    guidancePage,
  };
}

function pageToFeature(entry: PageEntry, language: string, opts: FeatureCatalogOptions): FeatureEntry {
  if (entry.disabledModuleId) return disabledModuleFeature(entry);
  const availability = pageAvailability(entry, opts);
  const labels = Object.fromEntries(LANGUAGES.map(language => [language, pageLabelIn(entry, language)])) as Record<Language, string>;
  const registered = screenRecordFor(entry.page);
  const guidancePage: PinnedPage | undefined =
    availability === 'module-off' ? { tab: 'settings', sub: 'modules' }
      : availability === 'developer-only' ? { tab: 'settings', sub: 'developer' }
        : undefined;
  return {
    id: featureIdForPage(entry.page),
    kind: 'page',
    area: areaForPage(entry.page),
    labels,
    descriptions: descriptionsForRecord(registered),
    synonyms: pageSynonyms(entry.page, labels),
    keywords: entry.keywords,
    page: availability === 'available' || entry.page.tab === 'settings' ? entry.page : undefined,
    availability,
    availabilityReason: availabilityReasonFor(entry, availability, registered),
    permissions: tabPermissions(MAIN_TABS.find(t => t.id === entry.page.tab)),
    disabledModuleId: entry.disabledModuleId,
    guidancePage,
  };
}

function pageLabelIn(entry: PageEntry, language: string): string {
  // pageIndex labels come from the registry (both languages); settings/report entries already carry
  // the requested language, so rebuild the other language from the registry when it differs.
  if (entry.disabledModuleId) return entry.label;
  if (entry.page.tab === 'reports' && entry.page.sub) {
    const report = reportById.get(entry.page.sub);
    const name = report?.label[language] || report?.label.en;
    if (name) return `${text('page.reportPrefix', language) || text('page.reportPrefix', 'en')}: ${name}`;
  }
  if (entry.page.tab === 'settings' && entry.page.sub) {
    const setting = settingById.get(entry.page.sub);
    const name = setting?.label[language] || setting?.label.en;
    if (name) return `${text('page.settingsPrefix', language) || text('page.settingsPrefix', 'en')}: ${name}`;
  }
  const tab = MAIN_TABS.find(t => t.id === entry.page.tab) || screenById.get(entry.page.tab);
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

function actionModuleId(spec: ActionSpec): string | undefined {
  if (spec.moduleId) return spec.moduleId;
  if (spec.page) return moduleOfTab(spec.page.tab);
  if (spec.record) {
    const tab = spec.record === 'invoice' ? 'sales' : spec.record === 'bill' ? 'purchases' : spec.record === 'customer' ? 'sales' : spec.record === 'vendor' ? 'purchases' : 'ledger';
    return moduleOfTab(tab);
  }
  return undefined;
}

function actionAvailability(spec: ActionSpec, opts: FeatureCatalogOptions): FeatureAvailability {
  if (spec.needsOwner && !opts.isOwner) return 'permission-limited';
  if (spec.needsEdit && !featureRoleCanEdit(opts.role)) return 'permission-limited';
  const moduleId = actionModuleId(spec);
  if (moduleId && !isModuleOn(opts.modules, moduleId)) return 'module-off';
  return 'available';
}

function actionPermissions(spec: ActionSpec): FeaturePermissions {
  const roles = spec.needsOwner ? ['owner'] : spec.needsEdit ? CAN_EDIT_ROLES : null;
  return {
    roles,
    ownerOnly: Boolean(spec.needsOwner),
    developerOnly: false,
    needsEdit: Boolean(spec.needsEdit),
    businessTypes: ['*'],
  };
}

function actionReason(spec: ActionSpec, availability: FeatureAvailability): FeatureAvailabilityReason | null {
  if (availability === 'module-off') return { code: 'module-disabled', moduleId: actionModuleId(spec), guidancePage: { tab: 'settings', sub: 'modules' } };
  if (availability === 'developer-only') return { code: 'developer-only', guidancePage: { tab: 'settings', sub: 'developer' } };
  if (availability === 'permission-limited') {
    return spec.needsOwner
      ? { code: 'role-missing', requiredRoles: ['owner'], guidancePage: { tab: 'settings', sub: 'groups' } }
      : { code: 'role-missing', requiredRoles: CAN_EDIT_ROLES };
  }
  return null;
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
    availabilityReason: actionReason(spec, availability),
    permissions: actionPermissions(spec),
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
    byId.set(feature.id, feature);
  }
  // Owner-only and developer-only screens are omitted from pageIndex when not allowed. List them as
  // explainable unavailable entries instead of pretending they do not exist (P2.9).
  for (const tab of SCREEN_TABS) {
    if (tab.id === 'accept-invite') continue;
    const id = featureIdForPage({ tab: tab.id });
    if (byId.has(id)) continue;
    const isOwnerOnly = Boolean(tab.requiresOwner && !opts.isOwner);
    const isDeveloperOnly = Boolean(tab.developerOnly && !opts.developerMode);
    if (!isOwnerOnly && !isDeveloperOnly) continue;
    const availability: FeatureAvailability = isOwnerOnly ? 'permission-limited' : 'developer-only';
    const labels = Object.fromEntries(LANGUAGES.map(language => [language, tab.label[language] || tab.label.en || tab.id])) as Record<Language, string>;
    const guidancePage: PinnedPage | undefined = availability === 'developer-only' ? { tab: 'settings', sub: 'developer' } : undefined;
    byId.set(id, {
      id,
      kind: 'page',
      area: areaForPage({ tab: tab.id }),
      labels,
      descriptions: descriptionsForRecord(tab),
      synonyms: pageSynonyms({ tab: tab.id }, labels),
      availability,
      availabilityReason: availability === 'developer-only'
        ? { code: 'developer-only', guidancePage }
        : { code: 'role-missing', requiredRoles: ['owner'] },
      permissions: tabPermissions(tab),
      guidancePage,
    });
  }
  for (const spec of ACTION_SPECS) {
    const feature = actionToFeature(spec, language, opts);
    byId.set(feature.id, feature);
  }
  return [...byId.values()];
}

export { actionNeedsEdit };
