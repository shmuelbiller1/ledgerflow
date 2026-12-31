/** Settings → Payment terms (CC-08): a term's days change in place (I-22), refused when already offered. */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PaymentTermsSettings } from '../components/platform/settings/PaymentTermsSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';

function withTerms(days: number[]): void {
  const state = useAuthStore.getState();
  state.setWorkspaces(state.workspaces.map(w => (w.id === 'component-workspace' ? { ...w, paymentTermDays: days } : w)));
}

beforeEach(() => { setComponentWorkspace('owner'); withTerms([7, 90]); });
afterEach(() => cleanup());

async function typeDays(term: number, value: string): Promise<HTMLInputElement> {
  await act(async () => { fireEvent.click(screen.getByTitle(`Click to edit days of net ${term}`)); });
  const input = screen.getByLabelText(`Days of Net ${term}`) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  return input;
}

test('I-22: a term\'s days change in place and the list is saved with the new term', async () => {
  const calls = stubFetchWithBodies(200, { status: 'ok' });
  render(<PaymentTermsSettings />);
  await typeDays(7, '10');
  await waitFor(() => assert.equal(calls.length, 1));
  assert.deepEqual(calls[0], { url: '/api/v1/commands/workspace.settings', method: 'POST', body: { workspaceId: 'component-workspace', input: { paymentTermDays: [10, 90] } } });
  await waitFor(() => assert.deepEqual(useAuthStore.getState().getCurrentWorkspace()?.paymentTermDays, [10, 90]));
});

test('I-22: a term already offered is refused before anything is sent', async () => {
  const calls = stubFetchWithBodies(200, { status: 'ok' });
  render(<PaymentTermsSettings />);
  await typeDays(7, '30');
  assert.ok(screen.getByText('Net 30 is already offered.'));
  assert.equal(calls.length, 0);
});

test('I-22: an accountant-only list is plain text for a bookkeeper', () => {
  setComponentWorkspace('bookkeeper');
  withTerms([7]);
  stubFetchWithBodies(200, {});
  render(<PaymentTermsSettings />);
  assert.ok(screen.getByText('Net 7'));
  assert.equal(screen.queryByTitle('Click to edit days of net 7'), null);
});
