/** The screen setup: which keys are layout, the reset, and putting a saved setup back (src/lib/layoutPreferences.ts). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLayout, belongsTo, isLayoutKey, isSyncedKey, resetLayout, snapshotLayout } from '../lib/layoutPreferences';
import { buttonOrderStorageKey } from '../lib/buttonOrder';
import { bookmarkStorageKey } from '../lib/bookmarks';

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
