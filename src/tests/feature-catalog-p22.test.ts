/**
 * P2.2 (OPEN-163) catalog contract: every entry in the one feature catalog has a stable id, names
 * and descriptions in English and Hebrew, synonyms, permissions, an availability reason when it is
 * off, and a destination a registry knows. The search matcher reads the same catalog.
 */
import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { featureCatalog } from '../lib/featureCatalog';
import { searchFeatures } from '../lib/featureSearch';
import { actionDestinationTab } from '../lib/featureActions';
import { pageIndex, searchPages } from '../config/pageIndex';
import { APP_TABS, REPORT_TABS_REGISTRY, SCREEN_TABS_REGISTRY, SETTINGS_TABS_REGISTRY } from '../config/registry';
import { MODULES } from '../lib/modules';
import { registerAreaText } from '../locales/table';
import heFeature from '../locales/he/feature-search.json';
import esFeature from '../locales/es/feature-search.json';

registerAreaText('he', 'feature-search', heFeature);
registerAreaText('es', 'feature-search', esFeature);

const HEBREW = /[\u05d0-\u05ea]/;
const ID_PATTERN = /^(page:[a-z0-9-]+(:[a-z0-9-]+)?|action:[A-Za-z]+|module:[a-z0-9-]+)$/;

const full = () => featureCatalog({ language: 'en', isOwner: true, developerMode: true, role: 'owner' });

function destinationKnown(page: { tab: string; sub?: string }): boolean {
  if (page.tab === 'reports' && page.sub) return REPORT_TABS_REGISTRY.some(r => r.id === page.sub);
  if (page.tab === 'settings' && page.sub) return SETTINGS_TABS_REGISTRY.some(s => s.id === page.sub);
  if (page.sub) return false;
  return APP_TABS.some(t => t.id === page.tab) || SCREEN_TABS_REGISTRY.some(t => t.id === page.tab);
}

describe('feature catalog fields (P2.2)', () => {
  test('every entry has a stable id, and ids are unique and do not change with language or role', () => {
    const base = full();
    assert.ok(base.length >= 240, `expected the full catalog, got ${base.length} entries`);
    const ids = base.map(entry => entry.id);
    assert.equal(new Set(ids).size, ids.length, 'catalog ids are unique');
    for (const id of ids) assert.match(id, ID_PATTERN, `id must be stable ASCII: ${id}`);

    const hebrewIds = featureCatalog({ language: 'he', isOwner: true, developerMode: true, role: 'owner' }).map(entry => entry.id);
    assert.deepEqual(hebrewIds, ids, 'language does not change ids');

    const limited = featureCatalog({
      language: 'en', isOwner: false, role: 'viewer', developerMode: false,
      modules: { payroll: false }, businessType: 'service',
    });
    for (const entry of limited) {
      if (entry.id.startsWith('module:')) continue;
      const original = base.find(item => item.id === entry.id);
      assert.ok(original, `unexpected id ${entry.id}`);
      assert.equal(entry.kind, original.kind, `${entry.id} keeps its kind`);
      assert.equal(entry.area, original.area, `${entry.id} keeps its area`);
    }
  });

  test('every entry has English and Hebrew names, a one-line description and synonyms in both languages', () => {
    for (const entry of full()) {
      assert.ok(entry.labels.en?.trim(), `${entry.id} has no English name`);
      assert.ok(entry.labels.he?.trim(), `${entry.id} has no Hebrew name`);
      assert.match(entry.labels.he, HEBREW, `${entry.id} Hebrew name is not Hebrew: ${entry.labels.he}`);
      assert.notEqual(entry.labels.he, entry.labels.en, `${entry.id} Hebrew name is a copy of English`);
      assert.ok(entry.descriptions.en?.trim(), `${entry.id} has no English description`);
      assert.ok(entry.descriptions.he?.trim(), `${entry.id} has no Hebrew description`);
      assert.match(entry.descriptions.he, HEBREW, `${entry.id} Hebrew description is not Hebrew`);
      assert.notEqual(entry.descriptions.he, entry.descriptions.en, `${entry.id} Hebrew description is a copy of English`);
      assert.ok(!entry.descriptions.en.includes('\n'), `${entry.id} description is one line`);
      assert.ok(entry.synonyms.en?.length > 0, `${entry.id} has no English synonyms`);
      assert.ok(entry.synonyms.he?.length > 0, `${entry.id} has no Hebrew synonyms`);
      assert.ok(entry.synonyms.he.some(word => HEBREW.test(word)), `${entry.id} has no Hebrew synonym`);
    }
  });

  test('a switched-off module keeps a Hebrew name, description and an availability reason', () => {
    const catalog = featureCatalog({ language: 'en', isOwner: false, role: 'viewer', modules: { payroll: false } });
    const payroll = catalog.find(entry => entry.id === 'module:payroll');
    assert.ok(payroll, 'module:payroll is listed when the module is off');
    assert.equal(payroll.availability, 'module-off');
    assert.equal(payroll.availabilityReason?.code, 'module-disabled');
    assert.equal(payroll.availabilityReason?.moduleId, 'payroll');
    assert.deepEqual(payroll.availabilityReason?.guidancePage, { tab: 'settings', sub: 'modules' });
    assert.match(payroll.labels.he, HEBREW);
    assert.match(payroll.descriptions.he, HEBREW);
    assert.notEqual(payroll.descriptions.he, payroll.descriptions.en);
    assert.equal(payroll.permissions.ownerOnly, false, 'a module being off does not make it owner-only');
    assert.equal(payroll.permissions.roles, null, 'a module being off does not name a missing role');
  });

  test('every off entry has an availability reason that matches its availability', () => {
    const catalog = featureCatalog({ language: 'en', isOwner: false, role: 'viewer', developerMode: false, modules: { payroll: false } });
    let moduleOff = 0;
    let permissionLimited = 0;
    for (const entry of catalog) {
      if (entry.availability === 'available') {
        assert.equal(entry.availabilityReason, null, `${entry.id} is available and has no reason`);
        continue;
      }
      assert.ok(entry.availabilityReason, `${entry.id} is ${entry.availability} without a reason`);
      if (entry.availability === 'module-off') {
        moduleOff++;
        assert.equal(entry.availabilityReason.code, 'module-disabled', entry.id);
        assert.ok(entry.availabilityReason.moduleId, `${entry.id} names the module`);
      } else if (entry.availability === 'permission-limited') {
        permissionLimited++;
        assert.equal(entry.availabilityReason.code, 'role-missing', entry.id);
        assert.ok(entry.availabilityReason.requiredRoles?.length, `${entry.id} names the roles`);
      } else if (entry.availability === 'developer-only') {
        assert.equal(entry.availabilityReason.code, 'developer-only', entry.id);
      } else {
        assert.equal(entry.availabilityReason.code, 'business-type', entry.id);
        assert.ok(entry.availabilityReason.businessTypes?.length, `${entry.id} names the business types`);
      }
    }
    assert.ok(moduleOff >= 1, 'the switched-off payroll module is module-off');
    assert.ok(permissionLimited >= 1, 'viewer actions are permission-limited');

    const invoice = catalog.find(entry => entry.id === 'action:newInvoice');
    assert.ok(invoice);
    assert.equal(invoice.availability, 'permission-limited');
    assert.equal(invoice.availabilityReason?.code, 'role-missing');
    assert.ok(invoice.availabilityReason?.requiredRoles?.includes('owner'));
    assert.equal(invoice.permissions.needsEdit, true);
    assert.equal(invoice.permissions.ownerOnly, false);
  });

  test('a reason code cannot conflict with another reason or with the permission metadata', () => {
    const allModulesOff = Object.fromEntries(MODULES.map(module => [module.id, false]));
    const catalogs = [
      full(),
      featureCatalog({ language: 'en', isOwner: false, role: 'viewer', developerMode: false, modules: { payroll: false } }),
      featureCatalog({ language: 'en', isOwner: true, role: 'owner', modules: allModulesOff, businessType: 'service' }),
    ];
    let checked = 0;
    for (const catalog of catalogs) {
      for (const entry of catalog) {
        const reason = entry.availabilityReason;
        if (!reason) continue;
        checked++;
        // Only the fields that belong to one reason code may be present.
        assert.equal(reason.moduleId !== undefined, reason.code === 'module-disabled', `${entry.id} moduleId field`);
        assert.equal(reason.requiredRoles !== undefined, reason.code === 'role-missing', `${entry.id} requiredRoles field`);
        assert.equal(reason.businessTypes !== undefined, reason.code === 'business-type', `${entry.id} businessTypes field`);
        if (reason.code === 'module-disabled') {
          // Module-off is never a role limit: permissions come from the module's tabs.
          const tabs = (APP_TABS as ReadonlyArray<{ id: string; requiresOwner?: boolean; developerOnly?: boolean }>)
            .filter(tab => MODULES.find(module => module.id === reason.moduleId)?.tabs.includes(tab.id));
          const ownerOnly = tabs.length > 0 && tabs.every(tab => Boolean(tab.requiresOwner));
          assert.equal(entry.permissions.ownerOnly, ownerOnly, `${entry.id} ownerOnly must come from the module's tabs`);
          assert.deepEqual(entry.permissions.roles, ownerOnly ? ['owner'] : null, `${entry.id} roles must come from the module's tabs`);
          assert.equal(entry.permissions.developerOnly, tabs.length > 0 && tabs.every(tab => Boolean(tab.developerOnly)), entry.id);
        } else if (reason.code === 'role-missing') {
          assert.deepEqual([...(reason.requiredRoles || [])].sort(), [...(entry.permissions.roles || [])].sort(), `${entry.id} role reason must match permission roles`);
        } else if (reason.code === 'business-type') {
          assert.deepEqual([...(reason.businessTypes || [])].sort(), [...entry.permissions.businessTypes].sort(), `${entry.id} business-type reason must match permission business types`);
        } else {
          assert.equal(entry.permissions.developerOnly, true, `${entry.id} developer-only reason must match permissions`);
        }
      }
    }
    assert.ok(checked >= 20, `expected many off entries, checked ${checked}`);
  });

  test('a business type that a feature does not suit is reported as availability reason', () => {
    const service = featureCatalog({ language: 'en', isOwner: true, role: 'owner', businessType: 'service' });
    const inventory = service.find(entry => entry.id === 'page:inventory');
    assert.ok(inventory);
    assert.equal(inventory.availability, 'business-type');
    assert.equal(inventory.availabilityReason?.code, 'business-type');
    assert.ok(inventory.availabilityReason?.businessTypes?.includes('retail'));
    assert.equal(inventory.permissions.businessTypes.includes('retail'), true);

    const retail = featureCatalog({ language: 'en', isOwner: true, role: 'owner', businessType: 'retail' });
    const available = retail.find(entry => entry.id === 'page:inventory');
    assert.equal(available?.availability, 'available');
    assert.equal(available?.availabilityReason, null);
  });

  test('every entry carries permission metadata and a destination the registry knows', () => {
    const allModulesOff = Object.fromEntries(MODULES.map(module => [module.id, false]));
    const catalogs = [
      full(),
      featureCatalog({ language: 'en', isOwner: false, role: 'viewer', developerMode: false }),
      featureCatalog({ language: 'en', isOwner: true, role: 'owner', modules: allModulesOff }),
    ];
    for (const catalog of catalogs) {
      for (const entry of catalog) {
        assert.ok(entry.permissions, `${entry.id} has no permissions`);
        assert.equal(typeof entry.permissions.ownerOnly, 'boolean');
        assert.equal(typeof entry.permissions.developerOnly, 'boolean');
        assert.equal(typeof entry.permissions.needsEdit, 'boolean');
        assert.ok(entry.permissions.businessTypes.length > 0, `${entry.id} has no business types`);
        if (entry.permissions.ownerOnly) assert.deepEqual(entry.permissions.roles, ['owner'], entry.id);
        if (entry.page) assert.ok(destinationKnown(entry.page), `${entry.id} points at unknown page ${JSON.stringify(entry.page)}`);
        if (entry.guidancePage) assert.ok(destinationKnown(entry.guidancePage), `${entry.id} guidance is unknown ${JSON.stringify(entry.guidancePage)}`);
        if (entry.actionId && entry.availability === 'available') {
          assert.ok(destinationKnown({ tab: actionDestinationTab(entry.actionId) }), `${entry.id} action destination is unknown`);
        }
      }
    }
  });

  test('search reads names, synonyms and descriptions from this catalog', () => {
    const catalog = full();
    const assets = catalog.find(entry => entry.id === 'page:assets');
    assert.ok(assets);
    assert.match(assets.descriptions.en, /depreciation/i);
    const byDescription = searchFeatures('depreciation', catalog, { language: 'en' }).map(result => result.entry.id);
    assert.ok(byDescription.includes('page:assets'), 'a word only in the catalog description finds the screen');

    const bySynonym = searchFeatures('proposals', catalog, { language: 'en' }).map(result => result.entry.id);
    assert.ok(bySynonym.includes('page:estimates'), 'catalog synonyms find the screen');

    const pageHits = searchPages(pageIndex('en'), 'depreciation');
    assert.ok(pageHits.some(hit => hit.page.tab === 'assets'), 'page search reads the catalog descriptions');
  });
});
