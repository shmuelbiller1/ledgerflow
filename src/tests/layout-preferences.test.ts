/** The screen setup: which keys are layout, the reset, and putting a saved setup back (src/lib/layoutPreferences.ts). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLayout, isLayoutKey, isSyncedKey, resetLayout, snapshotLayout } from '../lib/layoutPreferences';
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
  for (const k of ['lf_pinned_pages', 'lf_hidden_tabs_w', 'lf_dashboard_layout_v1:u:w', 'lf_columns:pl', 'lf_tx_layout_u', JSON.stringify(['lf_list_columns_v1', 'u', 'w', 'Bills'])]) assert.ok(isLayoutKey(k), k);
  assert.equal(isLayoutKey('lf_font_size_scale'), false);
  assert.ok(isSyncedKey('lf_font_size_scale'));
  for (const k of ['ledgerflow_current_workspace', 'ledgerflow_identity_email', 'lf_form_draft:x']) assert.equal(isSyncedKey(k), false, k);
});

test('reset removes the layout and keeps appearance and everything else', () => {
  const s = new Mem();
  s.setItem('lf_pinned_pages', '["a"]'); s.setItem(buttonOrderStorageKey('u', 'w'), '{}');
  s.setItem('lf_theme', 'dark'); s.setItem('ledgerflow_current_workspace', 'w');
  assert.equal(resetLayout(s), 2);
  assert.deepEqual([...s.m.keys()].sort(), ['ledgerflow_current_workspace', 'lf_theme']);
});

test('a saved setup is put back exactly, and keys reset on another device are removed here', () => {
  const a = new Mem();
  a.setItem('lf_pinned_pages', '["a"]'); a.setItem('lf_theme', 'dark'); a.setItem('ledgerflow_current_workspace', 'w');
  const saved = snapshotLayout(a);
  assert.deepEqual(saved, { lf_pinned_pages: '["a"]', lf_theme: 'dark' });
  const b = new Mem();
  b.setItem('lf_speed_dials', '{"x":1}'); b.setItem('ledgerflow_current_workspace', 'other');
  assert.equal(applyLayout(saved, b), true);
  assert.deepEqual(snapshotLayout(b), saved);
  assert.equal(b.getItem('ledgerflow_current_workspace'), 'other');
  assert.equal(applyLayout(saved, b), false, 'nothing to change the second time');
  assert.equal(applyLayout({ ledgerflow_identity_email: 'x' }, b) && b.getItem('ledgerflow_identity_email'), null, 'only setup keys are written');
});
