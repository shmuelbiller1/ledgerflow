/**
 * C-56: Settings → Facts (src/components/platform/settings/FactsSettings.tsx).
 *
 * What a person must be able to see and do: "Declared" and "Verified" stated in words with who
 * checked and when (never a field hidden in JSON), a verification that goes to the server with
 * `evidence.verify` and shows the server's own stamp back, declaring a fact, a viewer who cannot
 * change anything, a concurrent edit refused instead of overwritten, and the last editor from the
 * workspace's FACT_SOURCES_SET audit line.
 */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FactsSettings from '../components/platform/settings/FactsSettings';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { api, settingsScreenHarness } from './helpers/settingsScreenHarness';
import type { FactSources } from '../lib/rules/facts';

const harness = settingsScreenHarness();
function facts(value: FactSources) { harness.keep({ factSources: value }); }

test('declared and verified are stated in words, with who checked and when', () => {
  facts({ books: [
    { attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } },
    { attribute: 'registration', value: 'il:vat:123456789', evidence: { kind: 'registration', ref: '123456789', verifiedBy: 'test-user', verifiedAt: '2026-11-30' } },
  ] });
  render(<FactsSettings />);
  assert.match(screen.getByTestId('fact-status-0').textContent || '', /Declared/);
  const verified = screen.getByTestId('fact-status-1');
  assert.match(verified.textContent || '', /Verified/);
  assert.match(verified.textContent || '', /test-user/);
  assert.match(verified.textContent || '', /2026-11-30/);
  // the attribute is readable as a label, with the raw id under it for the rule reader
  assert.match(screen.getByTestId('fact-row-0').textContent || '', /Legal form/);
  assert.match(screen.getByTestId('fact-row-0').textContent || '', /legalForm/);
  assert.match(screen.getByTestId('facts-table').textContent || '', /123456789/);
});

test('marking a fact verified sends evidence.verify and shows the server stamp back', async () => {
  facts({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }] });
  render(<FactsSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Verify…' }));
  fireEvent.change(screen.getByLabelText('Evidence reference'), { target: { value: 'DOC-77' } });
  let sent: FactSources | undefined;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/workspaces\/component-workspace\/facts$/);
    assert.equal(init?.method, 'PUT');
    sent = JSON.parse(String(init?.body)).facts;
    return api({ status: 'success', facts: { books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', ref: 'DOC-77', verifiedBy: 'test-user', verifiedAt: '2026-12-04' } }] } });
  };
  fireEvent.click(screen.getByRole('button', { name: 'Mark verified' }));
  await waitFor(() => assert.ok(sent));
  assert.deepEqual(sent?.books?.[0].evidence, { kind: 'document', ref: 'DOC-77', verify: true });
  await waitFor(() => assert.match(screen.getByTestId('fact-status-0').textContent || '', /Verified/));
  const status = screen.getByTestId('fact-status-0');
  assert.match(status.textContent || '', /2026-12-04/);
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.factSources?.books?.[0].evidence?.verifiedBy, 'test-user');
  // the button is gone once the fact is verified — there is nothing left to verify
  assert.equal(screen.queryByRole('button', { name: 'Verify…' }), null);
});

test('declaring a fact adds it to the target and sends the whole set', async () => {
  facts({ books: [] });
  render(<FactsSettings />);
  assert.match(screen.getByText('No facts on this target yet.').textContent || '', /No facts/);
  fireEvent.click(screen.getByRole('button', { name: 'Declare fact' }));
  fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'llc' } });
  let sent: FactSources | undefined;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/workspaces\/component-workspace\/facts$/);
    sent = JSON.parse(String(init?.body)).facts;
    return api({ status: 'success', facts: sent });
  };
  fireEvent.click(screen.getByRole('button', { name: 'Add fact' }));
  await waitFor(() => assert.ok(sent));
  assert.deepEqual(sent?.books, [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }]);
  await screen.findByTestId('fact-row-0');
  assert.match(screen.getByTestId('fact-status-0').textContent || '', /Declared/);
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.factSources?.books?.length, 1);
});

test('a viewer sees the facts and no way to change them', () => {
  harness.asViewer();
  facts({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }] });
  render(<FactsSettings />);
  assert.ok(screen.getByTestId('facts-table'));
  assert.equal(screen.queryByRole('button', { name: 'Declare fact' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Verify…' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Remove' }), null);
});

test('a concurrent edit to the target is refused and the draft is retained', async () => {
  facts({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }] });
  render(<FactsSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Verify…' }));
  fireEvent.change(screen.getByLabelText('Evidence reference'), { target: { value: 'DOC-9' } });
  // another editor saves a different fact for the books while this draft is open
  harness.latest = { ...harness.latest, factSources: { books: [{ attribute: 'accountingMethod', value: 'cash', evidence: { kind: 'declared' } }] } };
  let writes = 0;
  globalThis.fetch = async () => { writes++; return api({ message: 'should not be sent' }, 500); };
  fireEvent.click(screen.getByRole('button', { name: 'Mark verified' }));
  await screen.findByRole('alert');
  assert.match(screen.getByRole('alert').textContent || '', /changed while you were editing/);
  assert.equal(writes, 0, 'the refused save must never reach the server');
  // the draft stays open with the typed reference
  assert.equal((screen.getByLabelText('Evidence reference') as HTMLInputElement).value, 'DOC-9');
});

test('the last editor comes from the workspace FACT_SOURCES_SET audit line', () => {
  facts({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }] });
  act(() => useLedgerStore.setState({ auditLogs: [{
    id: 'audit-1', action: 'FACT_SOURCES_SET', entityType: 'workspaces', entityId: harness.workspace.id,
    email: 'editor@example.test', timestamp: '2026-12-01T10:00:00.000Z', details: { description: 'Facts: 1 kept, 0 verified' },
  }] }));
  render(<FactsSettings />);
  const line = screen.getByTestId('facts-last-editor');
  assert.match(line.textContent || '', /editor@example.test/);
  assert.match(line.textContent || '', /Last saved by/);
});

test('the screen is Hebrew when the app is Hebrew', () => {
  facts({ books: [] });
  act(() => useUIStore.setState({ language: 'he' }));
  render(<FactsSettings />);
  assert.equal(screen.getByRole('heading', { level: 2 }).textContent, 'עובדות');
  assert.match(screen.getByRole('button', { name: 'הצהרת עובדה' }).textContent || '', /הצהרת עובדה/);
});
