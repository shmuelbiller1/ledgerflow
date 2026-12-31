import {
  ANALYTICAL_LENSES_REGISTRY,
  APP_TABS,
  SCREEN_TABS_REGISTRY,
  SYSTEM_COMMANDS,
  type CommandDefinition,
} from '../../../config/registry';
import { isModuleOn, MODULES, type Modules } from '../../../lib/modules';
import { areaForPage, featureAvailabilityReason, featureCatalog, type FeatureCatalogOptions } from '../../../lib/featureCatalog';
import { FEATURE_ACTION_SPECS, type FeatureActionSpec } from '../../../lib/featureActions';
import { FEATURE_ROLES, type FeatureActionId, type FeatureAreaId, type FeatureAvailability, type FeatureEntry, type FeatureRole } from '../../../lib/featureSearch';
import type { PinnedPage } from '../../../lib/pinnedPages';
import { COMMAND_MANIFEST } from '../../../generated/commands';
import { LANGUAGES, type Language } from '../../../locales/config';

/** The one classification used for commands in the P2.1 inventory. */
export type FeatureInventoryStatus = 'implemented' | 'partial' | 'unavailable' | 'internal-only';
export type FeatureInventoryKind = 'screen' | 'report' | 'setting' | 'module' | 'action' | 'command';
export type FeatureInventorySource =
  | 'APP_TABS' | 'REPORT_TABS_REGISTRY' | 'SETTINGS_TABS_REGISTRY' | 'SCREEN_TABS_REGISTRY'
  | 'INTELLIGENCE_TABS_REGISTRY' | 'ANALYTICAL_LENSES_REGISTRY'
  | 'MODULES' | 'FEATURE_ACTION_SPECS' | 'SYSTEM_COMMANDS' | 'COMMAND_MANIFEST';

export interface FeatureInventoryEntry {
  id: string;
  kind: FeatureInventoryKind;
  source: FeatureInventorySource;
  labels: Record<Language, string>;
  descriptions: Record<Language, string>;
  area: FeatureAreaId;
  route: string;
  page?: PinnedPage;
  actionId?: FeatureActionId;
  moduleId?: string;
  moduleEnabled?: boolean;
  moduleTabs?: string[];
  roles: FeatureRole[];
  businessTypes: string[];
  availability: FeatureAvailability;
  availabilityReason: string;
  status: FeatureInventoryStatus;
  help?: { en: string; he: string };
  command?: {
    name: string;
    category?: string;
    actionId?: string;
    risk?: string;
    scope?: string;
    roles: string[];
    sentence?: string;
    runPath?: string;
    previewPath?: string;
    internalOnly: boolean;
  };
}

export interface FeatureInventoryOptions extends FeatureCatalogOptions {
  modules?: Modules;
}

/** Routes that exist for the product, not for customer search or navigation. */
export const INVENTORY_INTERNAL_ROUTES: readonly string[] = ['accept-invite'];

// Commands that open a window or an import over the page have no page address; name the action they really run.
const ROUTE_BY_PALETTE_ACTION: Record<string, string> = {
  export: '#settings/export',
  'start-reconciliation': '#reconciliation',
  reports: '#reports',
  'open-converter': 'action:open-converter',
  'open-health-check': 'action:open-health-check',
  'open-command-center': 'action:open-command-center',
  'open-shortcuts': 'action:open-shortcuts',
  'quick-entry': 'action:quick-entry',
  'new-entry': 'action:new-entry',
  'paste-statement': 'action:paste-statement',
  'import_bank_csv': 'action:import_bank_csv',
  'switch-tab': '#dashboard',
};

function paletteRoute(command: CommandDefinition): string {
  const payload = command.payload as { tab?: string; subTab?: string; channel?: string } | undefined;
  if (payload?.tab) return `#${payload.tab}${payload.subTab ? `/${payload.subTab}` : ''}`;
  return ROUTE_BY_PALETTE_ACTION[command.actionId] || `#${command.actionId}`;
}

/**
 * The P2.1 rule for palette commands: a command with both names and a dispatchable action is
 * implemented; missing a language name is partial; no action or an unknown action is unavailable.
 */
export function classifyPaletteCommand(
  command: Pick<CommandDefinition, 'actionId' | 'label' | 'payload'>,
  knownActions: ReadonlySet<string>,
): FeatureInventoryStatus {
  if (!command.label?.en?.trim() || !command.label?.he?.trim()) return 'partial';
  if (!command.actionId?.trim()) return 'unavailable';
  if (knownActions.has(command.actionId)) return 'implemented';
  return 'unavailable';
}

/** The P2.1 rule for server command metadata: a command used only by the command router is internal-only. */
export function classifyManifestCommand(command: { description?: { sentence?: string }; roles?: readonly string[]; runPath?: string }): FeatureInventoryStatus {
  if (!command.runPath || !command.description?.sentence?.trim() || !command.roles?.length) return 'partial';
  return 'internal-only';
}

const PALETTE_KNOWN_ACTIONS = new Set<string>([
  ...APP_TABS.map(tab => tab.id),
  ...SCREEN_TABS_REGISTRY.map(tab => tab.id),
  ...Object.keys(ROUTE_BY_PALETTE_ACTION),
]);

function commandLabels(label: { en: string; he: string }): Record<Language, string> {
  return { en: label.en, he: label.he, es: label.en };
}

function commandDescriptions(command: CommandDefinition): Record<Language, string> {
  return Object.fromEntries(LANGUAGES.map(language => [
    language,
    `${command.category} command (${command.actionId})`,
  ])) as Record<Language, string>;
}

function entryFromCatalog(entry: FeatureEntry, opts: FeatureInventoryOptions, base: FeatureEntry): FeatureInventoryEntry {
  const page = base.page;
  const moduleId = base.moduleId;
  const moduleEnabled = moduleId ? isModuleOn(opts.modules, moduleId) : true;
  const availability: FeatureAvailability = entry.availability === 'available' && !moduleEnabled ? 'module-off' : entry.availability;
  return {
    id: base.id,
    kind: base.kind === 'action' ? 'action' : page?.tab === 'reports' ? 'report' : page?.tab === 'settings' && page.sub ? 'setting' : 'screen',
    source: base.kind === 'action'
      ? 'FEATURE_ACTION_SPECS'
      : page?.tab === 'reports'
        ? 'REPORT_TABS_REGISTRY'
        : page?.tab === 'settings' && page.sub
          ? 'SETTINGS_TABS_REGISTRY'
          : APP_TABS.some(tab => tab.id === page?.tab) ? 'APP_TABS' : 'SCREEN_TABS_REGISTRY',
    labels: base.labels as Record<Language, string>,
    descriptions: base.descriptions as Record<Language, string>,
    area: base.area,
    route: base.route,
    page: base.page,
    actionId: base.actionId,
    moduleId,
    moduleEnabled,
    roles: base.permission.roles,
    businessTypes: base.businessTypes,
    availability,
    availabilityReason: featureAvailabilityReason(availability, base.permission, 'en'),
    status: base.labels.en?.trim() && base.labels.he?.trim() && base.descriptions.en?.trim() && base.descriptions.he?.trim()
      ? 'implemented'
      : 'partial',
    help: { en: entry.descriptions.en || base.descriptions.en || '', he: entry.descriptions.he || base.descriptions.he || '' },
  };
}

/**
 * P2.1: the single inventory of actual user-facing features. Screens, reports, settings, modules,
 * actions and commands all come from their existing registries and generated command metadata;
 * nothing here is a second hand-kept destination list.
 */
export function featureInventory(opts: FeatureInventoryOptions = {}): FeatureInventoryEntry[] {
  const allModulesOn: Modules = Object.fromEntries(MODULES.map(module => [module.id, true]));
  const pageCatalog = featureCatalog({ ...opts, language: 'en', modules: allModulesOn, developerMode: true, isOwner: true, role: 'owner' });
  const offCatalog = featureCatalog({ ...opts, language: 'en', modules: Object.fromEntries(MODULES.map(module => [module.id, false])) });
  const localizedCatalog = featureCatalog({ ...opts, language: 'en', modules: allModulesOn, isOwner: opts.isOwner, developerMode: opts.developerMode, role: opts.role });
  const entries = new Map<string, FeatureInventoryEntry>();

  for (const base of pageCatalog) {
    if (base.id.startsWith('module:')) continue;
    const current = localizedCatalog.find(entry => entry.id === base.id) || base;
    const inventory = entryFromCatalog(current, opts, base);
    if (opts.modules && base.moduleId && !isModuleOn(opts.modules, base.moduleId)) {
      inventory.availability = 'module-off';
      inventory.availabilityReason = featureAvailabilityReason('module-off', base.permission, 'en');
    }
    entries.set(inventory.id, inventory);
  }

  // Internal routes are inventoried with their true status instead of silently disappearing.
  for (const routeId of INVENTORY_INTERNAL_ROUTES) {
    const tab = (SCREEN_TABS_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string>; help?: string; helpHe?: string }>).find(entry => entry.id === routeId);
    if (!tab) continue;
    const id = `page:${tab.id}`;
    if (entries.has(id)) continue;
    entries.set(id, {
      id,
      kind: 'screen',
      source: 'SCREEN_TABS_REGISTRY',
      labels: Object.fromEntries(LANGUAGES.map(language => [language, tab.label[language] || tab.label.en || tab.id])) as Record<Language, string>,
      descriptions: { en: tab.help || '', he: tab.helpHe || tab.help || '', es: tab.help || '' },
      area: areaForPage({ tab: tab.id }),
      route: `#${tab.id}`,
      page: { tab: tab.id },
      moduleEnabled: true,
      roles: [...FEATURE_ROLES],
      businessTypes: ['*'],
      availability: 'permission-limited',
      availabilityReason: featureAvailabilityReason('permission-limited', { ownerOnly: false }, 'en', true),
      status: 'internal-only',
      help: { en: tab.help || '', he: tab.helpHe || tab.help || '' },
    });
  }

  // Module definitions: enabled/disabled status is part of the inventory, even when off.
  for (const moduleEntry of offCatalog.filter(entry => entry.id.startsWith('module:'))) {
    const moduleId = moduleEntry.id.slice('module:'.length);
    const module = MODULES.find(definition => definition.id === moduleId);
    if (!module) continue;
    const enabled = isModuleOn(opts.modules, moduleId);
    const availability: FeatureAvailability = enabled ? 'available' : 'module-off';
    entries.set(moduleEntry.id, {
      id: moduleEntry.id,
      kind: 'module',
      source: 'MODULES',
      labels: moduleEntry.labels as Record<Language, string>,
      descriptions: moduleEntry.descriptions as Record<Language, string>,
      area: moduleEntry.area,
      route: moduleEntry.route,
      page: moduleEntry.page,
      moduleId,
      moduleEnabled: enabled,
      moduleTabs: [...module.tabs],
      roles: moduleEntry.permission.roles,
      businessTypes: moduleEntry.businessTypes,
      availability,
      availabilityReason: featureAvailabilityReason(availability, moduleEntry.permission, 'en'),
      status: moduleEntry.labels.en?.trim() && moduleEntry.labels.he?.trim() && moduleEntry.descriptions.en?.trim() && moduleEntry.descriptions.he?.trim()
        ? 'implemented'
        : 'partial',
    });
  }

  // Analytical lenses are tools on the Intelligence screen (not separate destination pages).
  for (const lens of ANALYTICAL_LENSES_REGISTRY as ReadonlyArray<{ id: string; label: Record<string, string>; help: string; helpHe?: string }>) {
    entries.set(`lens:${lens.id}`, {
      id: `lens:${lens.id}`,
      kind: 'screen',
      source: 'ANALYTICAL_LENSES_REGISTRY',
      labels: Object.fromEntries(LANGUAGES.map(language => [language, lens.label[language] || lens.label.en || lens.id])) as Record<Language, string>,
      descriptions: { en: lens.help || '', he: lens.helpHe || lens.help || '', es: lens.help || '' },
      area: 'reports',
      route: '#intelligence',
      page: { tab: 'intelligence' },
      moduleEnabled: true,
      roles: ['owner', 'accountant', 'bookkeeper', 'viewer'],
      businessTypes: ['*'],
      availability: 'available',
      availabilityReason: featureAvailabilityReason('available', { ownerOnly: false }, 'en'),
      status: lens.label.en?.trim() && lens.label.he?.trim() ? 'implemented' : 'partial',
      help: { en: lens.help || '', he: lens.helpHe || lens.help || '' },
    });
  }

  // Existing screen actions, from the one action spec list.
  for (const spec of FEATURE_ACTION_SPECS as readonly FeatureActionSpec[]) {
    const id = `action:${spec.id}`;
    if (entries.has(id)) continue;
    const base = pageCatalog.find(entry => entry.id === id);
    if (!base) continue;
    const current = localizedCatalog.find(entry => entry.id === id) || base;
    const inventory = entryFromCatalog(current, opts, base);
    if (opts.modules && base.moduleId && !isModuleOn(opts.modules, base.moduleId)) {
      inventory.availability = 'module-off';
      inventory.availabilityReason = featureAvailabilityReason('module-off', base.permission, 'en');
    }
    entries.set(inventory.id, inventory);
  }

  // Palette commands: actual customer-facing commands from SYSTEM_COMMANDS.
  for (const command of SYSTEM_COMMANDS as CommandDefinition[]) {
    const status = classifyPaletteCommand(command, PALETTE_KNOWN_ACTIONS);
    const payload = command.payload as { tab?: string; subTab?: string } | undefined;
    const route = paletteRoute(command);
    const page: PinnedPage | undefined = payload?.tab ? { tab: payload.tab, ...(payload.subTab ? { sub: payload.subTab } : {}) } : undefined;
    entries.set(`command:${command.id}`, {
      id: `command:${command.id}`,
      kind: 'command',
      source: 'SYSTEM_COMMANDS',
      labels: commandLabels(command.label),
      descriptions: commandDescriptions(command),
      area: page ? areaForPage(page) : 'settings',
      route,
      page,
      roles: ['owner', 'accountant', 'bookkeeper', 'viewer'],
      businessTypes: ['*'],
      availability: status === 'implemented' ? 'available' : status === 'partial' ? 'available' : 'permission-limited',
      availabilityReason: status === 'implemented'
        ? featureAvailabilityReason('available', { ownerOnly: false }, 'en')
        : featureAvailabilityReason('permission-limited', { ownerOnly: false }, 'en'),
      status,
      command: {
        name: command.id,
        category: command.category,
        actionId: command.actionId,
        roles: ['owner', 'accountant', 'bookkeeper', 'viewer'],
        internalOnly: false,
      },
    });
  }

  // Server command manifest: internal-only for customer-facing inventory; the router metadata is kept.
  for (const command of COMMAND_MANIFEST) {
    const status = classifyManifestCommand(command);
    entries.set(`command:${command.name}`, {
      id: `command:${command.name}`,
      kind: 'command',
      source: 'COMMAND_MANIFEST',
      labels: { en: command.name, he: command.name, es: command.name },
      descriptions: { en: command.description.sentence, he: command.description.sentence, es: command.description.sentence },
      area: 'accounting',
      route: command.runPath,
      roles: [...(command.roles as readonly FeatureRole[])],
      businessTypes: ['*'],
      availability: 'available',
      availabilityReason: featureAvailabilityReason('available', { ownerOnly: false }, 'en', true),
      status,
      command: {
        name: command.name,
        risk: command.risk,
        scope: (command as { scope?: string }).scope || 'workspace',
        roles: [...command.roles],
        sentence: command.description.sentence,
        runPath: command.runPath,
        previewPath: command.previewPath,
        internalOnly: true,
      },
    });
  }

  return [...entries.values()];
}

/** Small summary used by the evidence and guard test. */
export function featureInventorySummary(entries: readonly FeatureInventoryEntry[]): Record<string, number> {
  return entries.reduce<Record<string, number>>((counts, entry) => {
    const key = `${entry.status}:${entry.kind}`;
    counts[key] = (counts[key] || 0) + 1;
    counts.total = (counts.total || 0) + 1;
    return counts;
  }, {});
}

