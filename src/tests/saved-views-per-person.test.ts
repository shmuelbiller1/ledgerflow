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
test('views from before go, for all books, to the person who last used the browser, whoever signs in first', () => {
  const old = (name: string) => JSON.stringify([{ id: 'old', name, filter: {} } as unknown as SavedView]);
  localStorage.setItem('lf_saved_views_v2_one', old('Rent')); localStorage.setItem('lf_saved_views_v2_two', old('Fuel')); localStorage.setItem('lf_saved_views_v2', old('Oldest'));
  localStorage.setItem('lf_layout_owner', 'ann');
  store().loadViewsForWorkspace('one', 'ben');
  assert.deepEqual(mine(), [], 'not another person’s');
  localStorage.setItem('lf_layout_owner', 'ben');
  store().loadViewsForWorkspace('one', 'ann');
  assert.deepEqual(mine(), ['Rent']);
  store().loadViewsForWorkspace('two');
  assert.deepEqual(mine(), ['Fuel'], 'also of books that were not open');
  store().loadViewsForWorkspace('three');
  assert.deepEqual(mine(), ['Oldest'], 'and the ones all books shared');
  store().loadViewsForWorkspace('three', 'ben');
  assert.deepEqual(mine(), []);
  store().loadViewsForWorkspace('two', 'ann');
  assert.deepEqual(Object.keys(localStorage).filter(key => key.startsWith('lf_saved_views_v3:ben:') && !key.endsWith(':w')), []);
  localStorage.setItem('ledgerflow_current_workspace', 'two');
  store().resetToDefaultViews();
  store().loadViewsForWorkspace('two');
  assert.deepEqual(mine(), []);
  assert.ok(store().views.length > 0, 'the ready-made ones');
});
