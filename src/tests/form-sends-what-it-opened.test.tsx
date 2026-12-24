/** #1659: the save of an invoice or bill form says what the form showed when it was opened, so the server can tell a colleague's later change. */
import './helpers/dom';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useEntityOperations } from '../hooks/useEntityOperations';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
let sent: Array<{ command: string; input: Record<string, unknown> }> = [];

beforeEach(() => {
  setComponentWorkspace();
  sent = [];
  useLedgerStore.setState({ invoices: [{ id: 'doc', customerId: 'cedar', status: 'sent' }] as never, bills: [{ id: 'doc', vendorId: 'mill', status: 'approved' }] as never });
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const command = /\/commands\/((?:invoice|bill)\.update)/.exec(String(url))?.[1];
    if (command) sent.push({ command, input: JSON.parse(String(init?.body)).input });
    return Response.json({ status: 'success', data: {} });
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

for (const [path, command] of [['invoices', 'invoice.update'], ['bills', 'bill.update']] as const) {
  test(`${command}: the opened values of the fields it sends, and nothing of it is saved`, async () => {
    const { result } = renderHook(() => useEntityOperations());
    const openedAs = { id: 'doc', amountCents: 10000, status: 'sent', updatedAt: '2026-12-01T10:00:00.000Z', somethingElse: 'not sent back' };
    await act(async () => { assert.equal(await result.current.updateEntity(path, 'doc', { amountCents: 12000, notes: 'Call first', openedAs }), true); });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].command, command);
    assert.deepEqual(sent[0].input.opened, { amountCents: 10000, notes: null, updatedAt: '2026-12-01T10:00:00.000Z' });
    assert.equal('openedAs' in (sent[0].input.data as object), false);
  });
  test(`${command}: a change of one field in a list sends that field alone, as before`, async () => {
    const { result } = renderHook(() => useEntityOperations());
    await act(async () => { await result.current.updateEntity(path, 'doc', { dueDate: '2026-12-31' }); });
    assert.equal('opened' in sent[0].input, false);
  });
}
