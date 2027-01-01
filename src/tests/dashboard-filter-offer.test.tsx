import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FloDashboardFilterOffer } from '../areas/dashboard/ui/FloDashboardFilterOffer';
import { safeDashboardFilterOffer, type DashboardFilterOffer } from '../lib/floTurn';
import { dashboardFilterKey, readDashboardFilter } from '../areas/dashboard/domain/dashboardFilter';

afterEach(() => { cleanup(); localStorage.clear(); });

const offer: DashboardFilterOffer = {
  filter: { range: 'quarter', labels: 'property=H1', accountIds: ['bank'], accounts: [{ id: 'bank', name: 'Business bank' }] },
  period: { startDate: '2026-07-01', endDate: '2026-09-30' },
  follows: ['cash', 'profit'],
  cannotNarrow: ['owedToYou', 'youOwe'],
};

test('FILTERS: the offer says what follows and what cannot, and applies nothing until the button is pressed', () => {
  render(<FloDashboardFilterOffer offer={offer} uid="u1" workspaceId="w1" />);
  assert.match(screen.getByTestId('flo-dashboard-filter-summary').textContent!, /2026-07-01/);
  assert.match(screen.getByTestId('flo-dashboard-filter-summary').textContent!, /Business bank/);
  assert.match(screen.getByTestId('flo-dashboard-filter-offer').textContent!, /property=H1/);
  assert.match(screen.getByTestId('flo-dashboard-filter-offer').textContent!, /Cash, Profit/, 'the figures are named, not their keys');
  assert.match(screen.getByTestId('flo-dashboard-filter-offer').textContent!, /You owe/, 'the ones that cannot narrow are named too');
  assert.equal(localStorage.getItem(dashboardFilterKey('u1', 'w1')), null, 'nothing is kept before the person presses Show it');
  fireEvent.click(screen.getByTestId('flo-dashboard-filter-apply'));
  const kept = readDashboardFilter('u1', 'w1');
  assert.equal(kept.range, 'quarter');
  assert.equal(kept.labels, 'property=H1');
  assert.deepEqual(kept.accountIds, ['bank']);
  assert.match(screen.getByTestId('flo-dashboard-filter-done').textContent!, /never the books/);
  assert.equal(screen.getByTestId('flo-dashboard-filter-title').textContent, 'Flo offers a dashboard filter');
});

test('FILTERS: Not now keeps nothing and hides the card', () => {
  render(<FloDashboardFilterOffer offer={offer} uid="u1" workspaceId="w1" />);
  fireEvent.click(screen.getByTestId('flo-dashboard-filter-dismiss'));
  assert.equal(screen.queryByTestId('flo-dashboard-filter-offer'), null);
  assert.equal(localStorage.getItem(dashboardFilterKey('u1', 'w1')), null);
});

test('FILTERS: a filter offered by Flo is applied to the dashboard in this browser, never to another workspace', () => {
  render(<FloDashboardFilterOffer offer={offer} uid="u1" workspaceId="w1" />);
  fireEvent.click(screen.getByTestId('flo-dashboard-filter-apply'));
  assert.equal(readDashboardFilter('u1', 'w1').labels, 'property=H1');
  assert.equal(readDashboardFilter('u1', 'w2').labels, undefined, 'another workspace keeps its own filter');
  assert.equal(readDashboardFilter('u2', 'w1').labels, undefined, 'another person keeps their own filter');
});

test('FILTERS: back to normal clears the filter the person has in this browser', () => {
  localStorage.setItem(dashboardFilterKey('u1', 'w1'), JSON.stringify({ range: 'quarter', labels: 'property=H1' }));
  const clearOffer: DashboardFilterOffer = { clear: true, ...offer, filter: { range: 'month', labels: null, accountIds: [], accounts: [] }, follows: ['cash', 'owedToYou', 'youOwe', 'profit'], cannotNarrow: [] };
  render(<FloDashboardFilterOffer offer={clearOffer} uid="u1" workspaceId="w1" />);
  assert.match(screen.getByTestId('flo-dashboard-filter-summary').textContent!, /whole books/);
  assert.equal(readDashboardFilter('u1', 'w1').labels, 'property=H1', 'nothing is cleared before the press');
  fireEvent.click(screen.getByTestId('flo-dashboard-filter-apply'));
  assert.deepEqual(readDashboardFilter('u1', 'w1'), { range: 'month' });
  assert.equal(localStorage.getItem(dashboardFilterKey('u1', 'w1')), null, 'an empty filter is not kept at all');
});

test('FILTERS: a malformed offer is not shown at all', () => {
  assert.equal(safeDashboardFilterOffer(null), undefined);
  assert.equal(safeDashboardFilterOffer({ filter: { range: 'week' }, period: { startDate: '2026-01-01', endDate: '2026-01-31' } }), undefined);
  assert.equal(safeDashboardFilterOffer({ filter: { range: 'custom' }, period: { startDate: '2026-01-01', endDate: '2026-01-31' } }), undefined, 'a custom range without its dates is not a filter');
  const cleared = safeDashboardFilterOffer({ clear: true, filter: { range: 'month', labels: null, accountIds: [], accounts: [] }, period: { startDate: '2026-01-01', endDate: '2026-01-31' }, follows: ['cash'], cannotNarrow: [] });
  assert.equal(cleared?.clear, true, 'a clear offer keeps its flag');
  assert.deepEqual(cleared?.filter, { range: 'month', labels: null, accountIds: [], accounts: [] }, 'a clear offer carries no filter of its own');
  assert.deepEqual(cleared?.follows, [], 'nothing is said to follow a clear');
  assert.equal(safeDashboardFilterOffer({ clear: true })?.clear, true, 'a clear offer needs nothing else to be valid');
  const plain = safeDashboardFilterOffer({ filter: { range: 'month', labels: null, accountIds: ['a'], accounts: [] }, period: { startDate: '2026-01-01', endDate: '2026-01-31' }, follows: ['cash'], cannotNarrow: [] });
  assert.deepEqual(plain, {
    filter: { range: 'month', labels: null, accountIds: ['a'], accounts: [] },
    period: { startDate: '2026-01-01', endDate: '2026-01-31' },
    follows: ['cash'],
    cannotNarrow: [],
  });
  assert.equal(plain?.clear, undefined, 'a plain offer is not a clear offer');
});
