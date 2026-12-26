/** EASE P-15: two people who share a browser each have their own saved views; views saved before that become the person's whose browser it was. */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { useSavedViewsStore, type SavedView } from '../stores/useSavedViewsStore';

const store = useSavedViewsStore.getState;
const mine = () => store().views.filter(v => v.id.startsWith('view-custom') || v.id === 'old').map(v => v.name);
const view = (name: string) => ({ name, isDefault: false, filter: {} }) as unknown as Parameters<ReturnType<typeof store>['addSavedView']>[0];

test('a view belongs to the person who saved it', () => {
  localStorage.setItem('ledgerflow_current_workspace', 'w');
  store().loadViewsForWorkspace('w', 'ann');
  store().addSavedView(view('Rent'));
  store().loadViewsForWorkspace('w', 'ben');
  assert.deepEqual(mine(), []);
  store().addSavedView(view('Fuel'));
  store().loadViewsForWorkspace('w', 'ann');
  assert.deepEqual(mine(), ['Rent']);
  store().loadViewsForWorkspace('other-books');
  assert.deepEqual(mine(), []);
});
test('views from before are taken over by the person whose browser it was, and do not come back after a reset', () => {
  localStorage.setItem('ledgerflow_current_workspace', 'before');
  localStorage.setItem('lf_saved_views_v2_before', JSON.stringify([{ id: 'old', name: 'Old one', filter: {} } as unknown as SavedView]));
  localStorage.setItem('lf_layout_owner', 'ann');
  store().loadViewsForWorkspace('before', 'ben');
  assert.deepEqual([mine(), localStorage.getItem('lf_saved_views_v3:ben:before')], [['Old one'], null], 'shown as before, and not made another person’s own');
  store().loadViewsForWorkspace('before', 'ann');
  assert.ok(localStorage.getItem('lf_saved_views_v3:ann:before'));
  store().resetToDefaultViews();
  store().loadViewsForWorkspace('before');
  assert.deepEqual(mine(), []);
  assert.ok(store().views.length > 0, 'the ready-made ones');
});
