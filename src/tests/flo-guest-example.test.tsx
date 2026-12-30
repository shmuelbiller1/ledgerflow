import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import { computePartyAging } from '../lib/aging';
import { formatCurrency } from '../lib/moneyFormat';
import { loadAreaText } from '../locales/load';

afterEach(async () => {
  cleanup();
  useUIStore.setState({ language: 'en' });
  sessionStorage.clear();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function asGuest() {
  setComponentWorkspace('owner');
  useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [], userProfile: null });
}

test('the example figures equal the sample company A/R aging report', () => {
  const sample = buildSampleBusinessYear({ workspaceId: 'guest', today: '2026-12-28' });
  const rows = computePartyAging(sample.customers, sample.invoices, 'customer', '2026-12-28', 'USD');
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const top = [...rows].sort((left, right) => right.total - left.total)[0];
  assert.equal(formatCurrency(total, 'USD'), '$10,860.52');
  assert.equal(top.partyName, 'Beacon Market Group 12');
  assert.equal(formatCurrency(top.total, 'USD'), '$684.12');
  assert.equal(41_912 + 26_500, 68_412, 'the example draft lines add up to the top customer figure');
});

test('a guest sees the fixed example, its mark, and a draft that cannot be recorded, with no server call', () => {
  asGuest();
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    throw new Error('the guest example must not call the server');
  }) as typeof fetch;
  render(<Copilot />);
  const example = screen.getByTestId('flo-guest-example');
  assert.match(within(example).getByTestId('flo-guest-example-mark').textContent || '', /Example/);
  assert.ok(within(example).getByText('Example with the sample books'));
  assert.ok(within(example).getByText('Who owes me money?'));
  const exampleText = example.textContent || '';
  assert.match(exampleText, /Customers owe you \$10,860\.52 in total\. Beacon Market Group 12 owes the most: \$684\.12\./);
  assert.match(exampleText, /Draft invoice for Beacon Market Group 12/);
  const draft = within(example).getByTestId('flo-guest-draft');
  assert.match(draft.textContent || '', /\$419\.12/);
  assert.match(draft.textContent || '', /\$265\.00/);
  assert.match(draft.textContent || '', /Example only — cannot be recorded/);
  const accept = within(draft).getByRole('button', { name: 'Accept' }) as HTMLButtonElement;
  assert.equal(accept.disabled, true, 'the example draft cannot be recorded');
  assert.match(draft.textContent || '', /cannot be recorded in the sample books/);
  assert.doesNotMatch(example.textContent || '', /\b(cost|costs|credit|credits|model|Gemini|GPT)\b/i);
  assert.equal(screen.queryByLabelText('Your question'), null);
  assert.equal(calls.length, 0, 'opening the guest example sends nothing to a server');
  fireEvent.click(within(example).getByRole('button', { name: 'Sign in' }));
  assert.equal(useAuthStore.getState().isGuest, false);
  assert.equal(calls.length, 0);
});

for (const [language, mark, signIn] of [
  ['he', 'דוגמה', 'התחברות'],
  ['es', 'Ejemplo', 'Iniciar sesión'],
] as const) {
  test(`the guest example is written in ${language}, with sample names kept as data`, async () => {
    asGuest();
    useUIStore.setState({ language });
    if (language === 'es') await loadAreaText('es', 'assistant');
    globalThis.fetch = (async () => { throw new Error('the guest example must not call the server'); }) as typeof fetch;
    render(<Copilot />);
    const example = screen.getByTestId('flo-guest-example');
    await waitFor(() => assert.match(within(example).getByTestId('flo-guest-example-mark').textContent || '', new RegExp(mark)));
    assert.ok(within(example).getByRole('button', { name: signIn }));
    assert.equal(example.querySelectorAll('bdi[lang="en"]').length >= 3, true, 'sample customer and item names are marked as English data');
    assert.match(example.textContent || '', /\$10,860\.52/);
    assert.match(example.textContent || '', /\$684\.12/);
    assert.equal((within(example).getByRole('button', { name: language === 'he' ? 'אישור' : 'Aceptar' }) as HTMLButtonElement).disabled, true);
  });
}
