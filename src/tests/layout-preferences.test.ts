/** The screen setup: which keys are layout, the reset, and putting a saved setup back (src/lib/layoutPreferences.ts). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLayout, belongsTo, coversKey, editedSince, isLayoutKey, isSyncedKey, resetLayout, snapshotLayout, takeSavedWork } from '../lib/layoutPreferences';
import { buttonOrderStorageKey } from '../lib/buttonOrder';
import { bookmarkStorageKey } from '../lib/bookmarks';
import { exportTemplateKey } from '../lib/exportTemplates';
import { layoutScope, layoutsKey } from '../lib/compareLayouts';
import { listSavedFiltersKey } from '../lib/listSavedFilters';
import { reportViewsKey } from '../lib/reportViews';

class Mem {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

test('the keys each screen writes are recognised as layout; book data and session keys are not', () => {
  assert.ok(isLayoutKey(buttonOrderStorageKey('u', 'w')));
  assert.ok(isLayoutKey(bookmarkStorageKey('u', 'w')));
  for (const k of ['lf_speed_dials', 'lf_hidden_tabs_w', 'lf_dashboard_layout_v1:u:w', 'lf_columns:pl', 'lf_tx_layout_u', JSON.stringify(['lf_list_columns_v1', 'u', 'w', 'Bills'])]) assert.ok(isLayoutKey(k), k);
  assert.equal(isLayoutKey('lf_font_size_scale'), false);
  assert.ok(isSyncedKey('lf_font_size_scale'));
  for (const k of ['ledgerflow_current_workspace', 'ledgerflow_identity_email', 'lf_form_draft:x']) assert.equal(isSyncedKey(k), false, k);
});

test('reset removes the layout and keeps appearance and everything else', () => {
  const s = new Mem();
  s.setItem('lf_speed_dials', '{}'); s.setItem(buttonOrderStorageKey('u', 'w'), '{}'); s.setItem(buttonOrderStorageKey('other', 'w'), '{}');
  s.setItem('lf_theme', 'dark'); s.setItem('ledgerflow_current_workspace', 'w');
  assert.equal(resetLayout('u', s), 2);
  assert.deepEqual([...s.m.keys()].sort(), [buttonOrderStorageKey('other', 'w'), 'ledgerflow_current_workspace', 'lf_theme'].sort(), 'another person\'s layout is kept');
});

test('a saved setup is put back exactly, and keys reset on another device are removed here', () => {
  const a = new Mem();
  a.setItem('lf_speed_dials', '{"a":1}'); a.setItem('lf_theme', 'dark'); a.setItem(bookmarkStorageKey('other', 'w'), '[]'); a.setItem('ledgerflow_current_workspace', 'w');
  const saved = snapshotLayout('u', a);
  assert.deepEqual(saved, { lf_speed_dials: '{"a":1}', lf_theme: 'dark' }, 'another person\'s bookmarks are not copied');
  const b = new Mem();
  b.setItem('lf_chart_kind_v1:x', 'bar'); b.setItem('ledgerflow_current_workspace', 'other'); b.setItem(bookmarkStorageKey('other', 'w'), '[]');
  assert.equal(applyLayout(saved, 'u', b), true);
  assert.deepEqual(snapshotLayout('u', b), saved);
  assert.equal(b.getItem(bookmarkStorageKey('other', 'w')), '[]', 'another person\'s bookmarks are not removed');
  assert.equal(b.getItem('ledgerflow_current_workspace'), 'other');
  assert.equal(applyLayout(saved, 'u', b), false, 'nothing to change the second time');
  applyLayout({ ...saved, ledgerflow_identity_email: 'x' }, 'u', b);
  assert.equal(b.getItem('ledgerflow_identity_email'), null, 'only setup keys are written');
});

test('report column orders and statement periods are layout, and belong only to the person they name', () => {
  const order = JSON.stringify(['lf_report_order_v1', JSON.stringify(['u', 'w']), 'pnl', ['A', 'B']]);
  const periods = JSON.stringify(['lf_report_periods_v1', 'u', 'w', 'pnl', 'month', ['p1']]);
  assert.ok(isLayoutKey(order) && isLayoutKey(periods));
  assert.ok(belongsTo(order, 'u') && belongsTo(periods, 'u'));
  assert.equal(belongsTo(order, 'other'), false);
  assert.equal(belongsTo(periods, 'other'), false);
});

test('an entry too large for the profile is never copied, and so is not removed when the saved setup is put back', () => {
  const s = new Mem();
  const big = 'x'.repeat(30_000);
  s.setItem('lf_speed_dials', big);
  assert.deepEqual(snapshotLayout('u', s), {});
  applyLayout({}, 'u', s);
  assert.equal(s.getItem('lf_speed_dials'), big);
});

test('storage that cannot be read gives no snapshot, never an empty one that would erase the saved setup', () => {
  const broken = { get length(): number { throw new Error('blocked'); }, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  assert.equal(snapshotLayout('u', broken), null);
});

test('the language follows the person, and a setup saved before it was part of it does not turn the app back to English', () => {
  assert.ok(isSyncedKey('lf_language'));
  assert.equal(isLayoutKey('lf_language'), false, 'Reset layout keeps it');
  const here = new Mem();
  here.setItem('lf_language', 'he'); here.setItem('lf_theme', 'dark');
  assert.equal(applyLayout({ lf_theme: 'dark' }, 'u', here), false);
  assert.equal(here.getItem('lf_language'), 'he');
  assert.equal(snapshotLayout('u', here)?.lf_language, 'he', 'and the next save carries it to the profile');
  const elsewhere = new Mem();
  assert.equal(applyLayout({ lf_language: 'he' }, 'u', elsewhere), true);
  assert.equal(elsewhere.getItem('lf_language'), 'he');
});

const VIEWS = 'lf_saved_views_v3:u:w', FILTERS = listSavedFiltersKey('u', 'w', 'invoices');
const names = (raw: string | null | undefined, list?: string) => { const v = JSON.parse(raw || 'null'); return (list ? v[list] : v).map((x: { name: string }) => x.name); };

test('what a person saved under a name follows them, belongs to them alone, and a layout reset keeps it', () => {
  for (const k of [VIEWS, FILTERS, reportViewsKey('u', 'w'), exportTemplateKey('u', 'w', 'pnl'), layoutsKey(layoutScope('u', 'w'))]) {
    assert.ok(isSyncedKey(k) && !isLayoutKey(k), k);
    assert.ok(belongsTo(k, 'u') && !belongsTo(k, 'other'), k);
  }
  assert.ok(isSyncedKey('lf_print_paper'));
});

test('two browsers with saved work of their own: the first time it is joined, after that a deleted view is deleted', () => {
  const profile = { lf_theme: 'dark', [coversKey('u')]: '1', [VIEWS]: '[{"id":"a","name":"Rent"}]', [FILTERS]: '{"version":1,"filters":[{"name":"Late"}]}' };
  const here = new Mem();
  here.setItem(VIEWS, '[{"id":"b","name":"Fuel"},{"id":"a","name":"Rent, old"}]'); here.setItem(FILTERS, '{"version":1,"filters":[{"name":"Mine"},{"name":"Late"}]}'); here.setItem(reportViewsKey('u', 'w'), '{"version":1,"views":[]}');
  assert.equal(applyLayout(profile, 'u', here), true);
  assert.deepEqual(names(here.getItem(VIEWS)), ['Rent', 'Fuel']);
  assert.deepEqual(names(here.getItem(FILTERS), 'filters'), ['Late', 'Mine']);
  assert.ok(here.getItem(reportViewsKey('u', 'w')), 'what only this browser has stays');
  applyLayout({ [coversKey('u')]: '1', [VIEWS]: '[{"id":"b","name":"Fuel"}]' }, 'u', here);
  assert.deepEqual(names(here.getItem(VIEWS)), ['Fuel'], 'deleted in the other browser');
  assert.equal(here.getItem(FILTERS), null);
});

test('a copy saved by a version that did not know the saved work deletes none of it', () => {
  const here = new Mem();
  here.setItem(coversKey('u'), '1'); here.setItem(VIEWS, '[{"id":"a","name":"Rent"}]'); here.setItem('lf_speed_dials', '{}');
  applyLayout({ lf_theme: 'dark' }, 'u', here);
  assert.ok(here.getItem(VIEWS));
  assert.equal(here.getItem('lf_speed_dials'), null, 'the setup itself follows as before');
});

test('a browser whose setup is newer than the profile still takes the saved work from it, once', () => {
  const here = new Mem();
  here.setItem('lf_theme', 'light'); here.setItem(VIEWS, '[{"id":"b","name":"Fuel"}]');
  const profile = { lf_theme: 'dark', [coversKey('u')]: '1', [VIEWS]: '[{"id":"a","name":"Rent"}]' };
  takeSavedWork(profile, 'u', here);
  assert.deepEqual([names(here.getItem(VIEWS)), here.getItem('lf_theme')], [['Rent', 'Fuel'], 'light']);
  here.setItem(coversKey('u'), '1'); here.setItem(VIEWS, '[]');
  takeSavedWork(profile, 'u', here);
  assert.equal(here.getItem(VIEWS), '[]', 'what was deleted since does not come back');
});

test('a copy saved before the saved work was kept does not make old saved work look like a new change', () => {
  const now = { [FILTERS]: '{}', lf_theme: 'dark' };
  assert.equal(editedSince('{"lf_theme":"dark"}', now, 'u'), false);
  assert.equal(editedSince('{"lf_theme":"light"}', now, 'u'), true);
  assert.equal(editedSince(JSON.stringify({ [coversKey('u')]: '1', lf_theme: 'dark' }), now, 'u'), true);
});

test('compare layouts of two joined browsers: changing one keeps the others, and a full list takes no new one', async () => {
  const { readLayouts, saveLayout } = await import('../lib/compareLayouts');
  const kept = new Mem();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: kept, configurable: true });
  try {
    const layout = (name: string) => ({ name, pivotMode: 'matrix', rowDim: 'a', colDim: 'b', groupBy: 'month', period: 'all' }) as Parameters<typeof saveLayout>[1];
    kept.setItem(layoutsKey('u:w'), JSON.stringify(Array.from({ length: 21 }, (_, i) => layout(`L${i}`))));
    assert.equal(saveLayout('u:w', layout('l0'))?.length, 21);
    assert.equal(saveLayout('u:w', layout('New')), null);
    assert.equal(readLayouts('u:w').length, 21);
  } finally { if (before) Object.defineProperty(globalThis, 'localStorage', before); else Reflect.deleteProperty(globalThis, 'localStorage'); }
});

test('saved work too large for the profile is named there, so another browser keeps its own and loses nothing', () => {
  const key = exportTemplateKey('u', 'w', 'pl');
  const list = (...names: string[]) => JSON.stringify({ version: 1, templates: names.map(name => ({ name, columns: ['x'.repeat(name === 'Big' ? 21_000 : 5)] })) });
  const names = (store: Mem) => (JSON.parse(store.getItem(key) ?? '{"templates":[]}') as { templates: { name: string }[] }).templates.map(t => t.name).sort((a, b) => a.localeCompare(b));
  const one = new Mem(), two = new Mem();
  for (const store of [one, two]) store.setItem(coversKey('u'), '1');
  one.setItem(key, list('Small', 'Big')); two.setItem(key, list('Small', 'Other'));
  const copy = snapshotLayout('u', one)!;
  assert.equal(key in copy, false);
  assert.deepEqual(JSON.parse(copy[coversKey('u')]), [key]);
  applyLayout(copy, 'u', two);
  assert.deepEqual(names(two), ['Other', 'Small']);
  assert.equal(two.getItem(coversKey('u')), '1');
  // and back: the smaller copy joins the large one instead of taking its place
  applyLayout(snapshotLayout('u', two)!, 'u', one);
  assert.deepEqual(names(one), ['Big', 'Other', 'Small']);
  // one that does fit and is gone was deleted
  two.removeItem(key); one.setItem(key, list('Small'));
  applyLayout(snapshotLayout('u', two)!, 'u', one);
  assert.equal(one.getItem(key), null);
});
