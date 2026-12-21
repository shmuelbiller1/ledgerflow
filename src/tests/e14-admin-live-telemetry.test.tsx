/**
 * #1335 E14: simulated stress-test events are local test fixtures and must never be merged into
 * live telemetry counts or drills. The admin dashboard shows live events in the live stream and
 * simulated events in a clearly labelled, separate region.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('E14: admin telemetry keeps simulated events separate from live events', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('does not count local stress-test injections as live errors and labels them as simulated', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: 'admin-self', email: 'admin@example.com' } : state.user,
    }));
    const liveLog = {
      id: 'live-1', timestamp: '2026-12-20T10:00:00.000Z', statusCode: 503, method: 'GET',
      path: '/api/v1/ledger/report', ip: '10.0.0.1', apiKeyUsed: 'key_live', simulated: false,
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/telemetry')) {
        return json({ status: 'success', tenants: [{ id: 'ws-1', name: 'Acme' }], liveLogs: [liveLog] });
      }
      if (url.includes('/api/v1/admin/global-config')) {
        return json({ status: 'success', globalAdminConfig: { creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, maxRegistrationLimit: 100, freeWorkspaceTxCap: 100 } });
      }
      return json({});
    }) as typeof fetch;

    render(<SystemCommandCenter />);
    await waitFor(() => {
      assert.ok(screen.getByText(/Latest Events \(1\)/), 'one live event is counted');
    });

    fireEvent.click(screen.getByRole('button', { name: /503 Service Unavailable/ }));
    const simulated = await screen.findByRole('region', { name: 'Simulated test events' });
    assert.match(simulated.textContent || '', /Simulated test events — local only, not server telemetry/);
    assert.match(simulated.textContent || '', /HTTP_503 \[SIMULATED\]/);
    assert.ok(screen.getByText(/Latest Events \(1\)/), 'the injected simulated event is not added to the live count');
    assert.ok(screen.getByText(/Live local 5xx logs \(simulated events are counted separately\)/), 'the live list label does not claim to include simulated events');
  });
});
