import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_TABS,
  ANALYTICAL_LENSES_REGISTRY,
  INTELLIGENCE_TABS_REGISTRY,
  REPORT_TABS_REGISTRY,
  SCREEN_TABS_REGISTRY,
  SETTINGS_TABS_REGISTRY,
  SYSTEM_COMMANDS,
} from '../config/registry';
import { MODULES } from '../lib/modules';
import { FEATURE_ACTION_SPECS } from '../lib/featureActions';
import { FEATURE_ROLES } from '../lib/featureSearch';
import { featureCatalog } from '../lib/featureCatalog';
import {
  classifyManifestCommand,
  classifyPaletteCommand,
  featureInventory,
  featureInventorySummary,
} from '../areas/platform/domain/featureInventory';
import { COMMAND_MANIFEST } from '../generated/commands';
import { registerAreaText } from '../locales/table';
import enFeature from '../locales/en/feature-search.json';
import heFeature from '../locales/he/feature-search.json';
import esFeature from '../locales/es/feature-search.json';

registerAreaText('en', 'feature-search', enFeature);
registerAreaText('he', 'feature-search', heFeature);
registerAreaText('es', 'feature-search', esFeature);

const owner = { isOwner: true, role: 'owner', developerMode: true } as const;
const allModulesOn = Object.fromEntries(MODULES.map(module => [module.id, true]));

function catalogIds(): string[] {
  return featureCatalog({ language: 'en', ...owner, modules: allModulesOn }).map(entry => entry.id);
}

describe('P2.2 shared feature catalog metadata', () => {
  test('every catalog entry has stable ID, both names, synonyms, description, area, destination, availability and permission metadata', () => {
    const catalog = featureCatalog({ language: 'en', ...owner, modules: allModulesOn });
    const ids = catalog.map(entry => entry.id);
    assert.equal(new Set(ids).size, ids.length, 'catalog ids are unique and stable');
    assert.deepEqual(
      catalog.filter(entry => !/^(?:page|module|action):/.test(entry.id)).map(entry => entry.id),
      [],
      'every catalog id uses the stable prefix',
    );

    const missingEnglishNames: string[] = [];
    const missingHebrewNames: string[] = [];
    const missingSynonyms: string[] = [];
    const missingDescriptions: string[] = [];
    const missingHebrewDescriptions: string[] = [];
    const missingAreas: string[] = [];
    const missingDestinations: string[] = [];
    const missingAvailability: string[] = [];
    const missingPermission: string[] = [];
    const missingBusinessTypes: string[] = [];
    const missingRoutes: string[] = [];
    for (const entry of catalog) {
      if (!entry.labels.en?.trim()) missingEnglishNames.push(entry.id);
      if (!entry.labels.he?.trim()) missingHebrewNames.push(entry.id);
      for (const language of ['en', 'he', 'es'] as const) {
        if (!entry.synonyms[language]?.length) missingSynonyms.push(`${entry.id}:${language}`);
        if (!entry.descriptions[language]?.trim()) missingDescriptions.push(`${entry.id}:${language}`);
      }
      if (!/[\u05d0-\u05ea]/.test(entry.descriptions.he || '')) missingHebrewDescriptions.push(entry.id);
      if (!entry.area || entry.area === 'other') missingAreas.push(entry.id);
      if (!entry.page && !entry.actionId) missingDestinations.push(entry.id);
      if (!entry.availability || !entry.availabilityReason?.trim()) missingAvailability.push(entry.id);
      if (!entry.permission || entry.permission.roles.length === 0
        || entry.permission.roles.some(role => !FEATURE_ROLES.includes(role))) missingPermission.push(entry.id);
      if (!entry.businessTypes?.length) missingBusinessTypes.push(entry.id);
      if (!entry.route?.trim()) missingRoutes.push(entry.id);
    }
    // Today's leftovers are empty: this exact set may only shrink (a new screen may not add to it).
    assert.deepEqual(missingEnglishNames, []);
    assert.deepEqual(missingHebrewNames, []);
    assert.deepEqual(missingSynonyms, []);
    assert.deepEqual(missingDescriptions, []);
    assert.deepEqual(missingHebrewDescriptions, []);
    assert.deepEqual(missingAreas, []);
    assert.deepEqual(missingDestinations, []);
    assert.deepEqual(missingAvailability, []);
    assert.deepEqual(missingPermission, []);
    assert.deepEqual(missingBusinessTypes, []);
    assert.deepEqual(missingRoutes, []);
  });

  test('every registered screen, report and settings tab is in the catalog; only the internal invite route is left out', () => {
    const ids = new Set(catalogIds());
    const expected = new Set<string>();
    for (const tab of [...APP_TABS, ...SCREEN_TABS_REGISTRY]) expected.add(`page:${tab.id}`);
    for (const tab of REPORT_TABS_REGISTRY) expected.add(`page:reports:${tab.id}`);
    for (const tab of SETTINGS_TABS_REGISTRY) expected.add(`page:settings:${tab.id}`);
    for (const spec of FEATURE_ACTION_SPECS) expected.add(`action:${spec.id}`);
    const expectedSet = [...expected].filter(id => id !== 'page:accept-invite');
    const missing = expectedSet.filter(id => !ids.has(id));
    assert.deepEqual(missing, [], 'a registered screen missing from the catalog is a new fault');
    const excluded = [...new Set([...expected].filter(id => !ids.has(id)))].sort();
    assert.deepEqual(excluded, ['page:accept-invite'], 'only an internal route is outside the customer catalog');
  });

  test('Hebrew names use the registry and localized report/settings prefixes, and disabled-module labels stay bilingual', () => {
    const he = featureCatalog({ language: 'he', ...owner, modules: allModulesOn });
    assert.match(he.find(entry => entry.id === 'page:reports:pnl')!.labels.he, /^דוח: /);
    assert.match(he.find(entry => entry.id === 'page:settings:branding')!.labels.he, /^הגדרה: /);
    assert.match(he.find(entry => entry.id === 'page:sales')!.labels.he, /כסף נכנס/);

    const off = featureCatalog({ language: 'he', ...owner, modules: { ...allModulesOn, payroll: false } });
    const payroll = off.find(entry => entry.id === 'module:payroll')!;
    assert.ok(payroll.labels.he.includes('כבוי'), 'Hebrew off-module label is Hebrew');
    assert.ok(payroll.labels.en.includes('(off)') && payroll.labels.en.includes('turn on'), 'English off-module label is English');
    assert.notEqual(payroll.labels.he, payroll.labels.en);
    assert.equal(payroll.moduleId, 'payroll');
    assert.equal(payroll.moduleEnabled, false);
    assert.equal(payroll.availability, 'module-off');
    assert.ok(payroll.availabilityReason.length > 0);
    assert.deepEqual(payroll.page, { tab: 'settings', sub: 'modules' });
    assert.equal(payroll.route, '#settings/modules');
    assert.equal(payroll.permission.roles.length, FEATURE_ROLES.length);
    assert.deepEqual(payroll.businessTypes, APP_TABS.find(tab => tab.id === 'payroll')!.businessTypes);
  });

  test('permission and module metadata follow role, owner and module state, not only the display text', () => {
    const viewer = featureCatalog({ language: 'en', ...owner, role: 'viewer', isOwner: false, modules: allModulesOn });
    const invoice = viewer.find(entry => entry.id === 'action:newInvoice')!;
    assert.equal(invoice.availability, 'permission-limited');
    assert.equal(invoice.permission.editRequired, true);
    assert.deepEqual(invoice.permission.roles, ['owner', 'accountant', 'bookkeeper']);
    assert.match(invoice.availabilityReason, /cannot create or change/);

    const ownerCatalog = featureCatalog({ language: 'en', ...owner, modules: allModulesOn });
    const newEstimate = ownerCatalog.find(entry => entry.id === 'action:newEstimate')!;
    assert.equal(newEstimate.availability, 'available');
    assert.equal(newEstimate.moduleId, 'estimates');
    assert.equal(newEstimate.moduleEnabled, true);
    assert.equal(newEstimate.route, '#estimates/estimate/new');

    const budget = featureCatalog({ language: 'en', ...owner, modules: { ...allModulesOn, estimates: false } }).find(entry => entry.id === 'action:newEstimate')!;
    assert.equal(budget.availability, 'module-off');
    assert.equal(budget.moduleEnabled, false);
    assert.match(budget.availabilityReason, /module is off/i);
  });
});

describe('P2.1 feature inventory', () => {
  test('inventories every screen, report, settings tab, module, action and command from its registry', () => {
    const inventory = featureInventory({ ...owner, modules: allModulesOn });
    const ids = new Set(inventory.map(entry => entry.id));
    assert.equal(ids.size, inventory.length, 'inventory ids are unique');

    const missingScreens = [...APP_TABS, ...SCREEN_TABS_REGISTRY]
      .map(tab => `page:${tab.id}`)
      .filter(id => !ids.has(id));
    const missingReports = REPORT_TABS_REGISTRY.map(tab => `page:reports:${tab.id}`).filter(id => !ids.has(id));
    const missingSettings = SETTINGS_TABS_REGISTRY.map(tab => `page:settings:${tab.id}`).filter(id => !ids.has(id));
    const missingModules = MODULES.map(module => `module:${module.id}`).filter(id => !ids.has(id));
    const missingActions = FEATURE_ACTION_SPECS.map(spec => `action:${spec.id}`).filter(id => !ids.has(id));
    const missingPalette = SYSTEM_COMMANDS.map(command => `command:${command.id}`).filter(id => !ids.has(id));
    const missingManifest = COMMAND_MANIFEST.map(command => `command:${command.name}`).filter(id => !ids.has(id));
    assert.deepEqual(missingScreens, []);
    assert.deepEqual(missingReports, []);
    assert.deepEqual(missingSettings, []);
    assert.deepEqual(missingModules, []);
    assert.deepEqual(missingActions, []);
    assert.deepEqual(missingPalette, []);
    assert.deepEqual(missingManifest, []);
    assert.deepEqual(
      INTELLIGENCE_TABS_REGISTRY.map(tab => `page:${tab.id}`).filter(id => !ids.has(id)),
      [],
    );
    assert.deepEqual(
      ANALYTICAL_LENSES_REGISTRY.map(lens => `lens:${lens.id}`).filter(id => !ids.has(id)),
      [],
    );

    for (const entry of inventory) {
      assert.ok(entry.labels.en?.trim() && entry.labels.he?.trim(), `${entry.id} has both names`);
      assert.ok(entry.roles.length > 0, `${entry.id} has roles`);
      assert.ok(entry.businessTypes.length > 0, `${entry.id} has business types`);
      assert.ok(entry.route?.trim(), `${entry.id} has a direct route or destination`);
      assert.ok(entry.availabilityReason?.trim(), `${entry.id} explains availability`);
      assert.ok(entry.area, `${entry.id} has a business area`);
    }

    const screens = inventory.filter(entry => ['screen', 'report', 'setting'].includes(entry.kind));
    for (const entry of screens) {
      assert.ok(entry.help?.en && entry.help?.he, `${entry.id} carries bilingual screen help`);
      assert.equal(typeof entry.moduleEnabled, 'boolean', `${entry.id} carries module status`);
    }
  });

  test('distinguishes implemented, partial, unavailable and internal-only commands with exact leftovers', () => {
    const inventory = featureInventory({ ...owner, modules: allModulesOn });
    const palette = inventory.filter(entry => entry.source === 'SYSTEM_COMMANDS');
    const manifest = inventory.filter(entry => entry.source === 'COMMAND_MANIFEST');
    assert.equal(palette.length, SYSTEM_COMMANDS.length);
    assert.equal(manifest.length, COMMAND_MANIFEST.length);

    const partial = palette.filter(entry => entry.status === 'partial').map(entry => entry.id);
    const unavailable = palette.filter(entry => entry.status === 'unavailable').map(entry => entry.id);
    const notImplemented = palette.filter(entry => entry.status !== 'implemented').map(entry => entry.id);
    const notInternal = manifest.filter(entry => entry.status !== 'internal-only').map(entry => entry.id);
    assert.deepEqual(partial, [], 'today no palette command is partial; this set may only shrink');
    assert.deepEqual(unavailable, [], 'today no palette command is unavailable; this set may only shrink');
    assert.deepEqual(notImplemented, [], 'every palette command is implemented');
    assert.deepEqual(notInternal, [], 'every manifest-only server command stays internal-only until a customer surface maps it');

    const internalRoutes = inventory.filter(entry => entry.status === 'internal-only' && entry.kind !== 'command').map(entry => entry.id);
    assert.deepEqual(internalRoutes, ['page:accept-invite'], 'only the invite-link route is internal outside commands');

    assert.equal(classifyPaletteCommand({ actionId: 'quick-entry', label: { en: 'Quick entry', he: 'קליטה מהירה' }, payload: {} }, new Set(['quick-entry'])), 'implemented');
    assert.equal(classifyPaletteCommand({ actionId: 'quick-entry', label: { en: 'Quick entry', he: '' }, payload: {} }, new Set(['quick-entry'])), 'partial');
    assert.equal(classifyPaletteCommand({ actionId: '', label: { en: 'Quick entry', he: 'קליטה מהירה' }, payload: {} }, new Set(['quick-entry'])), 'unavailable');
    assert.equal(classifyPaletteCommand({ actionId: 'unknown-action', label: { en: 'Quick entry', he: 'קליטה מהירה' }, payload: {} }, new Set(['quick-entry'])), 'unavailable');
    assert.equal(classifyManifestCommand({ description: { sentence: 'Does something.' }, roles: ['owner'], runPath: '/api/v1/commands/x' }), 'internal-only');
    assert.equal(classifyManifestCommand({ description: { sentence: '' }, roles: ['owner'], runPath: '/api/v1/commands/x' }), 'partial');

    const summary = featureInventorySummary(inventory);
    assert.equal(summary.total, inventory.length);
    assert.ok((summary['internal-only:command'] || 0) === COMMAND_MANIFEST.length);

    // Commands that open a window over the page name the action they run, never a different page.
    const overlayRoutes: Record<string, string> = {
      calibrate: 'action:open-converter',
      'health-check': 'action:open-health-check',
      'run-audit': 'action:open-health-check',
      'system-center': 'action:open-command-center',
      'keyboard-shortcuts': 'action:open-shortcuts',
      'quick-entry': 'action:quick-entry',
    };
    for (const [commandId, route] of Object.entries(overlayRoutes)) {
      assert.equal(inventory.find(entry => entry.id === `command:${commandId}`)?.route, route, `command:${commandId}`);
    }
  });

  test('module and action inventory carries disabled status, roles and business types', () => {
    const modules = { ...allModulesOn, payroll: false, inventory: false };
    const inventory = featureInventory({ ...owner, role: 'viewer', modules });
    const payrollModule = inventory.find(entry => entry.id === 'module:payroll')!;
    assert.equal(payrollModule.moduleEnabled, false);
    assert.equal(payrollModule.availability, 'module-off');
    const payrollScreen = inventory.find(entry => entry.id === 'page:payroll')!;
    assert.equal(payrollScreen.moduleEnabled, false);
    assert.equal(payrollScreen.availability, 'module-off');
    const inventoryPage = inventory.find(entry => entry.id === 'page:inventory')!;
    assert.equal(inventoryPage.moduleEnabled, false);
    assert.equal(inventoryPage.businessTypes.includes('*'), false, 'inventory keeps its APP_TABS business types');
    const invoice = inventory.find(entry => entry.id === 'action:newInvoice')!;
    assert.equal(invoice.availability, 'permission-limited');
    assert.deepEqual(invoice.roles, ['owner', 'accountant', 'bookkeeper']);
    const newPurchaseOrder = inventory.find(entry => entry.id === 'action:newPurchaseOrder')!;
    assert.equal(newPurchaseOrder.kind, 'action');
    assert.ok(newPurchaseOrder.businessTypes.includes('retail'));
  });
});
