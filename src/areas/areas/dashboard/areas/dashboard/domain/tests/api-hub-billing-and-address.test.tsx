/**
 * The API page's Billing tab shows the plan the server reports (it once showed an invented balance and "Pro $5/mo"),
 * and the API examples use the address the person has open, never a fixed domain their key would be sent to.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { ApiHubBilling } from '../components/platform/ApiHubBilling';
import { ApiHubDocGetStatus } from '../components/platform/ApiHubCoreDocs';
import { useApiHubModel } from '../components/platform/useApiHubModel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('the Billing tab shows the server\'s plan and people limit, with no price of its own', t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async () => new Response('[]', { status: 200 }));
  const { result } = renderHook(() => useApiHubModel());
  const { rerender } = render(<ApiHubBilling model={{ ...result.current, billing: { plan: 'free', effectivePlan: 'pro', effectiveSeatLimit: 25 } }} />);
  assert.ok(screen.getByText('Pro'));
  assert.ok(screen.getByText('25'));
  assert.ok(screen.getByRole('button', { name: 'Open Billing' }));
  assert.doesNotMatch(document.body.textContent || '', /\$|100,000|stress/i);
  rerender(<ApiHubBilling model={{ ...result.current, billing: null }} />);
  assert.equal(screen.getAllByText('—').length, 2, 'unknown until the server answers, never a made-up figure');
});

test('the API examples point at the site that is open', t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async () => new Response('[]', { status: 200 }));
  const { result } = renderHook(() => useApiHubModel());
  for (const docLang of ['curl', 'python', 'node'] as const) {
    render(<ApiHubDocGetStatus model={{ ...result.current, docLang } as typeof result.current} />);
    assert.ok((document.body.textContent || '').includes(`"${window.location.origin}/api/v1/status`), docLang);
    cleanup();
  }
});
