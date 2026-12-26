/** Paying by the month or by the year on the two price screens (#1423 CR9). */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BillingSettings from '../components/platform/settings/BillingSettings';
import { PricingPage } from '../components/commercial/PricingPage';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('the pricing page shows the price of a month, and of a year when that is picked', () => {
  render(<PricingPage />);
  assert.ok(screen.getByText('$99'));
  fireEvent.click(screen.getByRole('button', { name: /Pay yearly/ }));
  for (const price of ['$0', '$290', '$990', '$2,990']) assert.ok(screen.getByText(price), price);
  assert.equal(screen.getAllByText('/ year').length, 4);
  assert.equal(screen.queryByText('$99'), null);
});

test('Settings, Billing: the checkout is asked for the period on the screen', async t => {
  setComponentWorkspace('owner');
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/billing/checkout')) { sent.push(JSON.parse(String(init?.body))); return Response.json({ message: 'stop here' }, { status: 400 }); }
    return Response.json({ plan: 'free', effectivePlan: 'free', hasSubscription: false, checkoutReady: true });
  });
  render(<BillingSettings />);
  const buy = () => screen.getByRole('button', { name: /^Upgrade to Growth/ }) as HTMLButtonElement;
  await waitFor(() => assert.equal(buy().disabled, false));
  fireEvent.click(screen.getByRole('button', { name: /Pay yearly/ }));
  assert.ok(screen.getByText('$290'));
  fireEvent.click(buy());
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual([(sent[0] as { plan: string }).plan, (sent[0] as { period: string }).period], ['growth', 'year']);
});

test('Settings, Billing: a company that pays by the year sees yearly prices first', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ plan: 'pro', effectivePlan: 'pro', hasSubscription: true, checkoutReady: true, billingCycle: 'yearly' }));
  render(<BillingSettings />);
  await waitFor(() => assert.ok(screen.getByText('$990')));
  assert.equal(screen.getByRole('button', { name: /Pay yearly/ }).getAttribute('aria-pressed'), 'true');
  assert.ok(screen.getByText(/To change between monthly and yearly/));
});
