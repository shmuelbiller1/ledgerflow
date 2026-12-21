import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import SetupWizard from '../components/onboarding/SetupWizard';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Workspace } from '../types';

const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

interface Call { url: string; method: string; body: unknown }

function keepWrites() {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    return new Response(JSON.stringify({ status: 'success', data: { dimensions: [], saved: 1, axes: ['world'] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return calls;
}

beforeEach(() => {
  useAuthStore.setState({
    user: { uid: 'u1', getIdToken: async () => 'token' } as never,
    isGuest: false,
    currentWorkspaceId: 'w1',
    workspaces: [{ id: 'w1', uid: 'u1', name: 'Acme', currency: 'USD', timezone: deviceZone, fiscalYearStartMonth: 1, businessType: '', createdAt: '2026-01-01', roles: { u1: 'owner' } } as Workspace],
  });
  useLedgerStore.setState({ accounts: [] });
});

afterEach(() => cleanup());

describe('multi-entity industry blueprint guided setup', () => {
  test('shows axes, sample values and tax warning, then saves axes and values through workspace commands', async () => {
    const calls = keepWrites();
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);

    fireEvent.click(screen.getByLabelText('Shop'));
    const blueprintGroup = screen.getByRole('group', { name: 'Multi-entity starting point (optional)' });
    fireEvent.click(within(blueprintGroup).getByLabelText('Real estate group preset'));

    assert.ok(screen.getByText(/Legal entity \(world, world, self-balancing\)/));
    assert.ok(screen.getByText(/Property \(property, self-balancing\)/));
    assert.ok(screen.getByText(/entity-1 \(world\)/));
    assert.ok(screen.getByText(/does not create tax registrations, tax profiles or legal identities/));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });

    const axesCall = calls.find(c => c.url.includes('/commands/workspace.dimensionaxes'));
    assert.ok(axesCall, 'axes are saved with the workspace.dimensionaxes command');
    const dimensions = (axesCall.body as { input: { dimensions: Array<{ id: string; role?: string; isWorld?: boolean }> } }).input.dimensions;
    assert.equal(dimensions.find(d => d.id === 'world')?.isWorld, true);
    assert.equal(dimensions.find(d => d.id === 'world')?.role, 'self-balancing');
    assert.equal(dimensions.find(d => d.id === 'property')?.role, 'self-balancing');

    const nodeCalls = calls.filter(c => c.url.includes('/commands/workspace.dimensionnode'));
    assert.equal(nodeCalls.length, 3, 'each sample value is created through workspace.dimensionnode');
    const nodeInputs = nodeCalls.map(c => (c.body as { input: { node: { id: string; dimensionId: string; description: string }; createOnly: boolean } }).input);
    assert.ok(nodeInputs.every(i => i.createOnly === true), 'create-only preserves any existing label value');
    assert.deepEqual(nodeInputs.map(i => `${i.node.dimensionId}:${i.node.id}`), ['world:entity-1', 'property:property-1', 'location:location-1']);
    assert.ok(nodeInputs.every(i => i.node.description.startsWith('Replace with')), 'sample values say they must be replaced');

    const written = JSON.stringify(calls);
    assert.doesNotMatch(written, /taxProfiles|taxRegistration|vatNumber|legalForm|customFields/);
    assert.ok(screen.getByRole('heading', { name: 'Chart of accounts' }));
  });

  test('choosing no blueprint keeps the existing wizard flow and sends no blueprint values', async () => {
    const calls = keepWrites();
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText('Shop'));
    const blueprintGroup = screen.getByRole('group', { name: 'Multi-entity starting point (optional)' });
    fireEvent.click(within(blueprintGroup).getByLabelText('Real estate group preset'));
    fireEvent.click(within(blueprintGroup).getByLabelText('No multi-entity preset'));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });

    assert.equal(calls.some(c => c.url.includes('/commands/workspace.dimensionnode')), false);
    const axesCall = calls.find(c => c.url.includes('/commands/workspace.dimensionaxes'));
    const axes = (axesCall?.body as { input?: { dimensions?: Array<{ id: string }> } } | undefined)?.input?.dimensions || [];
    assert.ok(axes.some(a => a.id === 'location'));
    assert.equal(axes.some(a => a.id === 'property' || a.id === 'world'), false, 'no blueprint axes were added');
    assert.ok(screen.getByRole('heading', { name: 'Chart of accounts' }));
  });
});
