import { APP_TABS, REPORT_TABS_REGISTRY, SCREEN_TABS_REGISTRY, SETTINGS_TABS_REGISTRY } from '../config/registry';
import { pageIndex, type PageEntry } from '../config/pageIndex';
import { isModuleOn, moduleOfTab, MODULES, type ModuleDefinition, type Modules } from './modules';
import { featureSearch } from '../locales/areas/featureSearch';
import {
  actionNeedsEdit,
  featurePermissionForAction,
  featureRoleCanEdit,
  FEATURE_ACTION_SPECS,
  type FeatureActionSpec,
} from './featureActions';
import {
  FEATURE_ROLES,
  type FeatureAreaId,
  type FeatureAvailability,
  type FeatureEntry,
  type FeaturePermission,
  type FeatureRole,
} from './featureSearch';
import type { PinnedPage } from './pinnedPages';
import { NEW_RECORD_TABS, newRecordHash } from './recordLinks';
import { isLanguage, LANGUAGES, type Language } from '../locales/config';

export interface FeatureCatalogOptions {
  language?: string;
  developerMode?: boolean;
  modules?: Modules;
  isOwner?: boolean;
  role?: string | null;
}

type RegistryEntry = {
  id: string;
  label: Record<string, string>;
  help?: string;
  helpHe?: string;
  requiresOwner?: boolean;
  developerOnly?: boolean;
  businessTypes?: string[];
};

const SCREEN_BY_ID = new Map<string, RegistryEntry>(([...APP_TABS, ...SCREEN_TABS_REGISTRY] as RegistryEntry[]).map(entry => [entry.id, entry]));
const REPORT_BY_ID = new Map<string, RegistryEntry>((REPORT_TABS_REGISTRY as RegistryEntry[]).map(entry => [entry.id, entry]));
const SETTINGS_BY_ID = new Map<string, RegistryEntry>((SETTINGS_TABS_REGISTRY as RegistryEntry[]).map(entry => [entry.id, entry]));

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
const AREA_BY_TAB: Record<string, FeatureAreaId> = {
  dashboard: 'accounting', inbox: 'accounting', 'email-inbox': 'accounting', practice: 'accounting', copilot: 'accounting',
  transactions: 'accounting', 'credit-notes': 'accounting', assets: 'accounting', register: 'accounting',
  ledger: 'accounting', intercompany: 'accounting', recurring: 'accounting', 'query-builder': 'accounting',
  banking: 'banking', 'audit-trail': 'accounting', 'client-queries': 'accounting', tasks: 'accounting',
  reconciliation: 'banking', 'month-end-close': 'accounting', 'fiscal-periods': 'accounting',
  sales: 'sales', estimates: 'sales', crm: 'sales', payments: 'sales', time: 'accounting',
  purchases: 'purchases', 'purchase-orders': 'purchases', inventory: 'purchases',
  loans: 'accounting', 'petty-cash': 'accounting', payroll: 'accounting',
  reports: 'reports', charts: 'reports', forecaster: 'reports', budgets: 'reports', projects: 'reports', intelligence: 'reports',
  settings: 'settings', 'data-health': 'settings', support: 'settings', help: 'settings', glossary: 'settings',
  vault: 'settings', pricing: 'settings', 'api-hub': 'settings', 'system-command-center': 'settings',
  architecture: 'settings', audit: 'accounting', 'time-machine': 'accounting', ask: 'accounting',
  'sandbox-review': 'accounting', magic: 'accounting', taxes: 'accounting', consolidation: 'accounting',
  'general-ledger': 'accounting', statement: 'accounting', 'tax-liability': 'accounting', 'accountant-queue': 'accounting',
  'accept-invite': 'other',
};

const AREA_BY_GROUP: Record<string, FeatureAreaId> = {
  dashboard: 'accounting',
  transactions: 'accounting',
  reconcile: 'banking',
  money_in: 'sales',
  money_out: 'purchases',
  reports: 'reports',
  settings: 'settings',
  plugins: 'accounting',
};

export function areaForPage(page: PinnedPage): FeatureAreaId {
  const explicit = AREA_BY_TAB[page.tab];
  if (explicit) return explicit;
  const tab = APP_TABS.find(entry => entry.id === page.tab);
  if (tab?.groupId && AREA_BY_GROUP[tab.groupId]) return AREA_BY_GROUP[tab.groupId];
  return 'other';
}

export function featureIdForPage(page: PinnedPage): string {
  return `page:${page.tab}${page.sub ? `:${page.sub}` : ''}`;
}

/** The hash or subpage route for a page; reports and settings keep their subpage. */
export function pageRoute(page: PinnedPage): string {
  return `#${page.tab}${page.sub ? `/${page.sub}` : ''}`;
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

function unique(values: string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

function bareLabel(label: string, language: string): string {
  const prefixes = [text('page.reportPrefix', language), text('page.settingsPrefix', language), 'Report', 'Settings'].filter(Boolean);
  for (const prefix of prefixes) {
    if (label.toLowerCase().startsWith(`${prefix.toLowerCase()}:`)) return label.slice(prefix.length + 1).trim();
  }
  return label.trim();
}

function pageSynonyms(page: PinnedPage, labels: Record<Language, string>): Record<Language, string[]> {
  const key = page.sub ? page.sub : page.tab;
  const id = PAGE_SYNONYM_ID[key];
  return Object.fromEntries(LANGUAGES.map(language => {
    const explicit = id ? commaList(id, language) : [];
    const fallback = [bareLabel(labels[language], language), labels[language]];
    return [language, unique([...explicit, ...fallback])];
  })) as Record<Language, string[]>;
}

function moduleOfEntry(moduleId: string): ModuleDefinition | undefined {
  return MODULES.find(module => module.id === moduleId);
}

function moduleTabLabels(module: ModuleDefinition, language: string): string {
  return module.tabs
    .map(tab => SCREEN_BY_ID.get(tab)?.label[language] || SCREEN_BY_ID.get(tab)?.label.en || '')
    .filter(Boolean)
    .join(' ')
    || module.name;
}

function moduleOffLabels(module: ModuleDefinition): Record<Language, string> {
  return Object.fromEntries(LANGUAGES.map(language => [
    language,
    featureSearch.t('module.offLabel', { name: moduleTabLabels(module, language) }, language),
  ])) as Record<Language, string>;
}

function moduleArea(module: ModuleDefinition): FeatureAreaId {
  for (const tab of module.tabs) {
    const area = AREA_BY_TAB[tab];
    if (area) return area;
  }
  return 'settings';
}

function moduleBusinessTypes(module: ModuleDefinition): string[] {
  const types = unique(module.tabs.flatMap(tab => SCREEN_BY_ID.get(tab)?.businessTypes || ['*']));
  return types.length ? types : ['*'];
}

function moduleDescriptions(module: ModuleDefinition): Record<Language, string> {
  const helpHe = module.tabs.map(tab => SCREEN_BY_ID.get(tab)?.helpHe).find(Boolean);
  return {
    en: module.about || text('guidance.moduleOff', 'en'),
    he: helpHe || text('guidance.moduleOff', 'he'),
    es: text('guidance.moduleOff', 'es'),
  };
}

function pageLabels(page: PinnedPage, entry: PageEntry): Record<Language, string> {
  if (entry.disabledModuleId) {
    const module = moduleOfEntry(entry.disabledModuleId);
    if (module) return moduleOffLabels(module);
  }
  if (page.tab === 'reports' && page.sub) {
    const report = REPORT_BY_ID.get(page.sub);
    return Object.fromEntries(LANGUAGES.map(language => {
      const name = report?.label[language] || report?.label.en || page.sub;
      return [language, `${text('page.reportPrefix', language) || 'Report'}: ${name}`];
    })) as Record<Language, string>;
  }
  if (page.tab === 'settings' && page.sub) {
    const setting = SETTINGS_BY_ID.get(page.sub);
    return Object.fromEntries(LANGUAGES.map(language => {
      const name = setting?.label[language] || setting?.label.en || page.sub;
      return [language, `${text('page.settingsPrefix', language) || 'Settings'}: ${name}`];
    })) as Record<Language, string>;
  }
  const tab = SCREEN_BY_ID.get(page.tab);
  return Object.fromEntries(LANGUAGES.map(language => [language, tab?.label[language] || tab?.label.en || entry.label])) as Record<Language, string>;
}

function pageHelp(page: PinnedPage, entry: PageEntry): { en: string; he: string } {
  if (entry.disabledModuleId) {
    const module = moduleOfEntry(entry.disabledModuleId);
    return module ? moduleDescriptions(module) as { en: string; he: string } : { en: text('guidance.moduleOff', 'en'), he: text('guidance.moduleOff', 'he') };
  }
  const source = page.tab === 'reports' && page.sub
    ? REPORT_BY_ID.get(page.sub)
    : page.tab === 'settings' && page.sub
      ? SETTINGS_BY_ID.get(page.sub)
      : SCREEN_BY_ID.get(page.tab);
  return {
    en: source?.help || '',
    he: source?.helpHe || source?.help || '',
  };
}

function pagePermission(page: PinnedPage): FeaturePermission {
  const source = page.tab === 'reports' && page.sub
    ? REPORT_BY_ID.get(page.sub)
    : page.tab === 'settings' && page.sub
      ? SETTINGS_BY_ID.get(page.sub)
      : SCREEN_BY_ID.get(page.tab);
  const ownerOnly = Boolean(source?.requiresOwner);
  const developerOnly = Boolean(source?.developerOnly);
  const roles: FeatureRole[] = ownerOnly ? ['owner'] : [...FEATURE_ROLES];
  return { roles, ownerOnly, developerOnly, editRequired: false };
}

function pageBusinessTypes(page: PinnedPage): string[] {
  if (page.tab === 'reports' || page.tab === 'settings') return ['*'];
  const source = SCREEN_BY_ID.get(page.tab);
  const types = unique(source?.businessTypes || []);
  return types.length ? types : ['*'];
}

/** Localized reason for an entry's availability state; reused by the inventory. */
export function featureAvailabilityReason(
  availability: FeatureAvailability,
  permission: Pick<FeaturePermission, 'ownerOnly'>,
  language: string,
  internalOnly = false,
): string {
  if (internalOnly) return text('availability.internalOnly', language) || 'Internal route, not shown in customer search.';
  if (availability === 'available') return text('availability.available', language) || 'Available in this workspace.';
  if (availability === 'module-off') return text('guidance.moduleOff', language) || 'This module is off.';
  if (availability === 'developer-only') return text('guidance.developer', language) || 'Available only in developer mode.';
  return permission.ownerOnly
    ? text('guidance.permission', language) || 'Limited to the workspace owner.'
    : text('guidance.editRole', language) || 'Your role cannot create or change records.';
}

function pageAvailability(entry: PageEntry, opts: FeatureCatalogOptions): FeatureAvailability {
  if (entry.disabledModuleId) return 'module-off';
  const tab = entry.page.tab;
  const registered = SCREEN_BY_ID.get(tab);
  if (registered?.developerOnly && !opts.developerMode) return 'developer-only';
  if (registered?.requiresOwner && !opts.isOwner) return 'permission-limited';
  return 'available';
}

function pageModuleId(page: PinnedPage, entry: PageEntry): string | undefined {
  if (entry.disabledModuleId) return entry.disabledModuleId;
  return moduleOfTab(page.tab);
}

function pageToFeature(entry: PageEntry, opts: FeatureCatalogOptions): FeatureEntry {
  const availability = pageAvailability(entry, opts);
  const labels = pageLabels(entry.page, entry);
  const help = pageHelp(entry.page, entry);
  const permission = pagePermission(entry.page);
  const moduleId = pageModuleId(entry.page, entry);
  const moduleEnabled = moduleId ? isModuleOn(opts.modules, moduleId) : true;
  const guidancePage: PinnedPage | undefined =
    availability === 'module-off' ? { tab: 'settings', sub: 'modules' }
      : availability === 'developer-only' ? { tab: 'settings', sub: 'developer' }
        : undefined;
  const page = availability === 'available' || entry.disabledModuleId ? entry.page : (entry.page.tab === 'settings' ? entry.page : undefined);
  const disabledModule = entry.disabledModuleId ? moduleOfEntry(entry.disabledModuleId) : undefined;
  return {
    id: entry.disabledModuleId ? `module:${entry.disabledModuleId}` : featureIdForPage(entry.page),
    kind: 'page',
    area: disabledModule ? moduleArea(disabledModule) : areaForPage(entry.page),
    labels,
    descriptions: {
      en: help.en,
      he: help.he,
      es: help.en,
    },
    synonyms: disabledModule
      ? Object.fromEntries(LANGUAGES.map(language => [language, unique([labels[language], moduleTabLabels(disabledModule, language)])])) as Record<Language, string[]>
      : pageSynonyms(entry.page, labels),
    keywords: entry.keywords,
    page,
    availability,
    availabilityReason: featureAvailabilityReason(availability, permission, langOf(opts.language)),
    moduleId,
    moduleEnabled,
    businessTypes: disabledModule ? moduleBusinessTypes(disabledModule) : pageBusinessTypes(entry.page),
    permission,
    route: pageRoute(entry.page),
    disabledModuleId: entry.disabledModuleId,
    guidancePage,
  };
}

function actionAvailability(spec: FeatureActionSpec, opts: FeatureCatalogOptions): FeatureAvailability {
  const permission = featurePermissionForAction(spec);
  if (permission.ownerOnly && !opts.isOwner) return 'permission-limited';
  if (permission.editRequired && !featureRoleCanEdit(opts.role)) return 'permission-limited';
  const tab = spec.page?.tab || (spec.record ? NEW_RECORD_TABS[spec.record] : undefined);
  const moduleId = spec.moduleId || (tab ? moduleOfTab(tab) : undefined);
  if (moduleId && !isModuleOn(opts.modules, moduleId)) return 'module-off';
  return 'available';
}

function actionModuleId(spec: FeatureActionSpec): string | undefined {
  if (spec.moduleId) return spec.moduleId;
  const tab = spec.page?.tab || (spec.record ? NEW_RECORD_TABS[spec.record] : undefined);
  return tab ? moduleOfTab(tab) : undefined;
}

function actionRoute(spec: FeatureActionSpec): string {
  if (spec.page) return pageRoute(spec.page);
  if (spec.record) return `#${newRecordHash(spec.record)}`;
  if (spec.id === 'recordExpense') return '#transactions';
  if (spec.id === 'importBank') return '#banking';
  if (spec.id === 'bringBooks') return '#settings/import';
  return `#${spec.id}`;
}

function actionBusinessTypes(spec: FeatureActionSpec): string[] {
  const tab = spec.page?.tab || (spec.record ? NEW_RECORD_TABS[spec.record] : undefined);
  if (tab) return pageBusinessTypes({ tab });
  return ['*'];
}

function actionToFeature(spec: FeatureActionSpec, opts: FeatureCatalogOptions): FeatureEntry {
  const key = `feature.${spec.id}`;
  const availability = actionAvailability(spec, opts);
  const permission = featurePermissionForAction(spec);
  const labels = Object.fromEntries(LANGUAGES.map(language => [language, text(`${key}.name`, language)])) as Record<Language, string>;
  const descriptions = Object.fromEntries(LANGUAGES.map(language => [language, text(`${key}.description`, language)])) as Record<Language, string>;
  const synonyms = Object.fromEntries(LANGUAGES.map(language => [language, commaList(`${key}.synonyms`, language)])) as Record<Language, string[]>;
  const guidancePage: PinnedPage | undefined =
    availability === 'module-off' ? { tab: 'settings', sub: 'modules' }
      : availability === 'permission-limited' && permission.ownerOnly ? { tab: 'settings', sub: 'groups' } : undefined;
  const moduleId = actionModuleId(spec);
  const moduleEnabled = moduleId ? isModuleOn(opts.modules, moduleId) : true;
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
    availabilityReason: featureAvailabilityReason(availability, permission, langOf(opts.language)),
    moduleId,
    moduleEnabled,
    businessTypes: actionBusinessTypes(spec),
    permission,
    route: actionRoute(spec),
    disabledModuleId: spec.moduleId,
    guidancePage,
  };
}

/**
 * The one customer-facing feature catalog (P2.2/P2.3): pages, reports, settings and the main jobs
 * derived from the existing registries and the text table. No separate list of destinations.
 */
export function featureCatalog(opts: FeatureCatalogOptions = {}): FeatureEntry[] {
  const language = langOf(opts.language);
  const pages = pageIndex(language, { developerMode: opts.developerMode, modules: opts.modules, isAdmin: opts.isOwner });
  const byId = new Map<string, FeatureEntry>();
  for (const entry of pages) {
    const feature = pageToFeature(entry, { ...opts, language });
    // A disabled module page from pageIndex already points to Settings → Modules.
    if (feature.availability === 'module-off' && entry.disabledModuleId) {
      feature.page = entry.page;
      feature.guidancePage = entry.page;
      feature.keywords = `${feature.keywords || ''} ${entry.disabledModuleId} ${moduleTabLabels(moduleOfEntry(entry.disabledModuleId)!, 'en')}`;
    }
    byId.set(feature.id, feature);
  }
  // Owner-only and developer-only screens are omitted from pageIndex when not allowed. List them as
  // explainable unavailable entries instead of pretending they do not exist (P2.9).
  for (const tab of SCREEN_TABS_REGISTRY as ReadonlyArray<RegistryEntry>) {
    if (tab.id === 'accept-invite') continue;
    const id = featureIdForPage({ tab: tab.id });
    if (byId.has(id)) continue;
    const source = SCREEN_BY_ID.get(tab.id) || tab;
    const isOwnerOnly = Boolean(source.requiresOwner && !opts.isOwner);
    const isDeveloperOnly = Boolean(source.developerOnly && !opts.developerMode);
    if (!isOwnerOnly && !isDeveloperOnly) continue;
    const availability: FeatureAvailability = isOwnerOnly ? 'permission-limited' : 'developer-only';
    const labels = Object.fromEntries(LANGUAGES.map(locale => [locale, source.label[locale] || source.label.en || tab.id])) as Record<Language, string>;
    const permission = pagePermission({ tab: tab.id });
    const moduleId = moduleOfTab(tab.id);
    byId.set(id, {
      id,
      kind: 'page',
      area: areaForPage({ tab: tab.id }),
      labels,
      descriptions: {
        en: source.help || '',
        he: source.helpHe || source.help || '',
        es: source.help || '',
      },
      synonyms: Object.fromEntries(LANGUAGES.map(locale => [locale, unique([labels[locale], bareLabel(labels[locale], locale)])])) as Record<Language, string[]>,
      availability,
      availabilityReason: featureAvailabilityReason(availability, permission, language),
      moduleId,
      moduleEnabled: moduleId ? isModuleOn(opts.modules, moduleId) : true,
      businessTypes: pageBusinessTypes({ tab: tab.id }),
      permission,
      route: pageRoute({ tab: tab.id }),
      guidancePage: availability === 'developer-only' ? { tab: 'settings', sub: 'developer' } : undefined,
    });
  }
  for (const spec of FEATURE_ACTION_SPECS) {
    const feature = actionToFeature(spec, { ...opts, language });
    byId.set(feature.id, feature);
  }
  return [...byId.values()];
}

export { actionNeedsEdit };
