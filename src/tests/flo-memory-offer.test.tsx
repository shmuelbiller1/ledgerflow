import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import { safeMemoryOffer } from '../components/intelligence/FloMemoryOffer';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup(); useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] }); globalThis.fetch = originalFetch;
  getSupabase().realtime.disconnect(); await getSupabase().auth.stopAutoRefresh();
});
const settings = { enabled: true, compressAfterDays: 1, budgetTokens: 16000 };

/** Asks one question whose answer carries the offer; `saves` collects what the yes sends. */
async function askFlo(saveStatus = 200) {
  const saves: unknown[] = [];
  setComponentWorkspace('viewer');
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith('/assistant/turn')) return Response.json({ status: 'success', answer: 'Here you are.', path: 'code', memoryOffer: { settings, maxTokens: 8000, retentionDays: 365 } });
    if (path.includes('assistant.setmemory')) {
      saves.push(JSON.parse(String(init?.body)));
      return saveStatus === 200 ? Response.json({ status: 'success', data: { settings } }) : Response.json({ message: 'no' }, { status: saveStatus });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Who owes me?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await screen.findByRole('group', { name: 'Should Flo remember your conversations?' });
  return saves;
}

test('yes turns memory on with the offered settings and says so', async () => {
  const saves = await askFlo();
  assert.equal(saves.length, 0, 'nothing is turned on by asking');
  assert.ok(screen.getByText(/for 365 days.*8,000 extra tokens/));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, remember' }));
  await screen.findByText(/Flo remembers your conversations from now on/);
  assert.equal(saves.length, 1);
  assert.match(JSON.stringify(saves[0]), /"enabled":true,"compressAfterDays":1,"budgetTokens":16000/);
  assert.equal(screen.queryByRole('button', { name: 'Yes, remember' }), null);
});

test('no closes the question and sends nothing', async () => {
  const saves = await askFlo();
  fireEvent.click(screen.getByRole('button', { name: 'No, thanks' }));
  assert.equal(screen.queryByRole('group', { name: 'Should Flo remember your conversations?' }), null);
  assert.ok(screen.getByText('Here you are.'));
  assert.equal(saves.length, 0);
});

test('when saving fails the question stays and says so; an offer without its price is not shown', async () => {
  await askFlo(500);
  fireEvent.click(screen.getByRole('button', { name: 'Yes, remember' }));
  await screen.findByText('The memory setting could not be saved.');
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Yes, remember' }) as HTMLButtonElement).disabled, false));
  assert.equal(safeMemoryOffer({ settings }), undefined);
  assert.equal(safeMemoryOffer({ settings: { ...settings, enabled: false }, maxTokens: 1, retentionDays: 1 }), undefined);
});
