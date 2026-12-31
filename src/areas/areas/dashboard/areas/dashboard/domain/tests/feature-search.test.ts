import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { featureCatalog, featureAreaLabel, areaForPage, featureIdForPage } from '../lib/featureCatalog';
import { searchFeatures, confidentResults, scoreFeature, type FeatureEntry } from '../lib/featureSearch';
import { canUseFeature, guidanceFor } from '../lib/featureActions';
import { moduleOfTab, isModuleOn } from '../lib/modules';
import { registerAreaText } from '../locales/table';
import heFeature from '../locales/he/feature-search.json';
import { APP_TABS, REPORT_TABS_REGISTRY, SETTINGS_TABS_REGISTRY, SCREEN_TABS_REGISTRY } from '../config/registry';

registerAreaText('he', 'feature-search', heFeature);

const ids = (query: string, opts: Parameters<typeof featureCatalog>[0] = {}, language = 'en') =>
  searchFeatures(query, featureCatalog({ language, ...opts }), { language }).map(result => result.entry.id);
const topId = (query: string, opts: Parameters<typeof featureCatalog>[0] = {}, language = 'en') => ids(query, opts, language)[0];

describe('feature catalog (P2.3)', () => {
  test('ordinary features sit in logical business areas and every destination is registered', () => {
    const catalog = featureCatalog({ language: 'en', isOwner: true });
    assert.equal(catalog.find(e => e.id === 'action:newInvoice')?.area, 'sales');
    assert.equal(catalog.find(e => e.id === 'action:newBill')?.area, 'purchases');
    assert.equal(catalog.find(e => e.id === 'action:reconcile')?.area, 'banking');
    assert.equal(catalog.find(e => e.id === 'action:newCustomer')?.area, 'sales');
    assert.equal(catalog.find(e => e.id === 'action:newVendor')?.area, 'purchases');
    assert.ok(featureAreaLabel('sales', 'he').length > 0);
    for (const entry of catalog) {
      if (!entry.page) continue;
      const tab = entry.page.tab;
      const knownTab = APP_TABS.some(t => t.id === tab) || SCREEN_TABS_REGISTRY.some(t => t.id === tab);
      const knownReport = tab === 'reports' && entry.page.sub && REPORT_TABS_REGISTRY.some(r => r.id === entry.page!.sub);
      const knownSetting = tab === 'settings' && entry.page.sub && SETTINGS_TABS_REGISTRY.some(s => s.id === entry.page!.sub);
      assert.ok(knownTab || knownReport || knownSetting, `unregistered destination ${entry.id}: ${JSON.stringify(entry.page)}`);
    }
    assert.equal(areaForPage({ tab: 'sales' }), 'sales');
    assert.equal(featureIdForPage({ tab: 'reports', sub: 'pnl' }), 'page:reports:pnl');
  });
});

describe('shared feature matcher (P2.7)', () => {
  test('synonyms, misspellings, full sentences and Hebrew reach the right feature', () => {
    assert.ok(ids('proposals').includes('page:estimates') || ids('proposals').includes('action:estimateToInvoice'));
    assert.ok(ids('estmates').includes('page:estimates') || ids('estmates').includes('action:estimateToInvoice'));
    assert.equal(topId('how do I send an invoice to a customer'), 'action:newInvoice');
    assert.ok(ids('bank matching reconciliation').includes('action:reconcile'));
    assert.ok(ids('customer owes me money receivables').includes('action:whoOwesMe'));
    assert.ok(ids('who do I owe money to').includes('action:whoDoIOwe'));
    assert.equal(topId('חשבונית חדשה', { language: 'he' }, 'he'), 'action:newInvoice');
    assert.ok(ids('מי חייב לי כסף', { language: 'he' }, 'he').includes('action:whoOwesMe'));
    assert.ok(ids('הצעות מחיר', { language: 'he' }, 'he').includes('page:estimates'));
  });

  test('an exact word beats a prefix and a prefix beats a typo', () => {
    const entry = (label: string, synonyms: string[] = []): FeatureEntry => ({
      id: `test:${label}`, kind: 'page', area: 'other', labels: { en: label }, descriptions: { en: '' },
      synonyms: { en: synonyms }, availability: 'available', availabilityReason: '', moduleEnabled: true,
      businessTypes: ['*'], permission: { roles: ['owner', 'accountant', 'bookkeeper', 'viewer'], ownerOnly: false, developerOnly: false, editRequired: false },
      route: '#test',
    });
    const exact = scoreFeature(entry('Bill'), 'bill', 'en')!.score;
    const prefix = scoreFeature(entry('Billing'), 'bill', 'en')!.score;
    const typo = scoreFeature(entry('Bell'), 'bill', 'en')!.score;
    assert.ok(exact > prefix && prefix > typo, `label scores exact=${exact} prefix=${prefix} typo=${typo}`);
    const synExact = scoreFeature(entry('Unrelated', ['bills']), 'bills', 'en')!.score;
    const synPrefix = scoreFeature(entry('Unrelated', ['billing']), 'bills', 'en')!.score;
    const synTypo = scoreFeature(entry('Unrelated', ['bells']), 'bills', 'en')!.score;
    assert.ok(synExact > synPrefix && synPrefix > synTypo, `synonym scores exact=${synExact} prefix=${synPrefix} typo=${synTypo}`);
  });

  test('everyday words find their everyday page first, with main screens before reports', () => {
    const expected: Record<string, string> = {
      invoices: 'page:sales', customers: 'page:sales', sales: 'page:sales',
      bills: 'page:purchases', vendors: 'page:purchases', purchases: 'page:purchases',
      transactions: 'page:transactions', banking: 'page:banking', bank: 'page:banking',
      reconcile: 'page:reconciliation', reconciliation: 'page:reconciliation',
      reports: 'page:reports', report: 'page:reports', profit: 'page:reports:pnl', balance: 'page:reports:balance-sheet',
      settings: 'page:settings', currencies: 'page:settings:currencies', currency: 'page:settings:currencies',
      stock: 'page:inventory', items: 'page:inventory', inventory: 'page:inventory',
      employees: 'page:payroll', payroll: 'page:payroll', salary: 'page:payroll',
      taxes: 'page:taxes', assets: 'page:assets', projects: 'page:projects', budgets: 'page:budgets',
      forecast: 'page:forecaster', tasks: 'page:tasks', time: 'page:time',
      help: 'page:help', support: 'page:support',
      security: 'page:settings:security', team: 'page:settings:team', import: 'page:settings:import',
      export: 'page:settings:export', modules: 'page:settings:modules', templates: 'page:settings:templates',
      numbering: 'page:settings:numbering', branding: 'page:settings:branding', alerts: 'page:settings:alerts',
      billing: 'page:settings:billing', documents: 'page:vault', payments: 'page:payments',
      estimates: 'page:estimates', quotes: 'page:estimates', ledger: 'page:ledger',
      close: 'page:month-end-close', audit: 'page:audit-trail', dashboard: 'page:dashboard',
      overview: 'page:dashboard', refunds: 'page:credit-notes',
    };
    assert.ok(Object.keys(expected).length >= 40);
    for (const [word, page] of Object.entries(expected)) {
      assert.equal(topId(word, { role: 'owner', isOwner: true }), page, `"${word}" should open ${page} first`);
    }
  });

  test('ranking is deterministic and low-confidence or unrelated words are not confident suggestions', () => {
    const first = ids('report');
    const second = ids('report');
    assert.deepEqual(first, second);
    assert.ok(first.length > 1, 'ambiguous word offers more than one result');
    assert.deepEqual(ids('zzzqqq'), []);
    const vague = searchFeatures('zz', featureCatalog({ language: 'en' }), { language: 'en' });
    assert.equal(confidentResults(vague).some(r => r.confidence === 'low'), false);
  });
});

describe('permission and module gating (P2.9)', () => {
  test('a viewer sees create actions as permission-limited and cannot use them at click time', () => {
    const catalog = featureCatalog({ language: 'en', role: 'viewer', isOwner: false });
    const invoice = catalog.find(e => e.id === 'action:newInvoice')!;
    assert.equal(invoice.availability, 'permission-limited');
    assert.ok(searchFeatures('new invoice', catalog, { language: 'en' }).some(r => r.entry.id === invoice.id));
    assert.equal(canUseFeature(invoice, { role: 'viewer', isOwner: false }, moduleOfTab, isModuleOn), false);
    const owner = featureCatalog({ language: 'en', role: 'owner', isOwner: true }).find(e => e.id === 'action:newInvoice')!;
    assert.equal(canUseFeature(owner, { role: 'owner', isOwner: true }, moduleOfTab, isModuleOn), true);
  });

  test('a switched-off module is explained as turn-on, not missing', () => {
    const catalog = featureCatalog({ language: 'en', modules: { payroll: false }, role: 'owner', isOwner: true });
    const off = catalog.find(e => e.id === 'module:payroll');
    assert.ok(off, 'the off module is listed');
    assert.equal(off.availability, 'module-off');
    assert.deepEqual(off.page, { tab: 'settings', sub: 'modules' });
    assert.deepEqual(guidanceFor(off), { tab: 'settings', sub: 'modules' });
    assert.ok(ids('turn on payroll', { modules: { payroll: false }, role: 'owner', isOwner: true }).includes('module:payroll'));
    const estimates = featureCatalog({ language: 'en', modules: { estimates: false }, role: 'owner', isOwner: true }).find(e => e.id === 'action:estimateToInvoice')!;
    assert.equal(estimates.availability, 'module-off');
    assert.equal(canUseFeature(estimates, { modules: { estimates: false }, role: 'owner', isOwner: true }, moduleOfTab, isModuleOn), false);
  });

  test('owner-only screens are named as permission-limited for other people instead of disappearing', () => {
    const catalog = featureCatalog({ language: 'en', isOwner: false, role: 'accountant' });
    const admin = catalog.find(e => e.id === 'page:system-command-center');
    assert.ok(admin);
    assert.equal(admin.availability, 'permission-limited');
    assert.equal(canUseFeature(admin, { isOwner: false, role: 'accountant' }, moduleOfTab, isModuleOn), false);
  });
});
