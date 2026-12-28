/** The CRM forms in a browser page: what is sent, and what is never sent. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CrmLeadForm from '../areas/crm/ui/CrmLeadForm';
import CrmForecastView from '../areas/crm/ui/CrmForecastView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ leads: [], truncatedCollections: {} } as never); });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('a lead that arrives later fills its form; before that there is nothing to save over it', () => {
  setComponentWorkspace('owner', 'USD');
  render(<CrmLeadForm leadId="l1" onDone={() => {}} onMakeDeal={() => {}} canWrite />);
  assert.equal(screen.queryByRole('button', { name: 'Save' }), null);
  act(() => { useLedgerStore.setState({ leads: [{ id: 'l1', name: 'Dana Levi', email: 'dana@example.test' }] } as never); });
  assert.equal((screen.getByLabelText('Email') as HTMLInputElement).value, 'dana@example.test');
});

test('the same new lead sent again after a lost answer carries the same operation id; a changed one another', async () => {
  setComponentWorkspace('owner', 'USD');
  const ids: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('crm.leadcreate')) ids.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
    return answer({ message: 'The answer got lost' }, 503);
  }) as typeof fetch;
  render(<CrmLeadForm onDone={() => {}} onMakeDeal={() => {}} canWrite />);
  const save = async (count: number) => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); await waitFor(() => assert.equal(ids.length, count)); await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Save' }))); };
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dana Levi' } });
  await save(1);
  await save(2);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dana Cohen' } });
  await save(3);
  assert.ok(ids[0]);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
});

test('with more deals than the browser holds, the forecast shows the figures of the server, or says it cannot', async () => {
  setComponentWorkspace('owner', 'JPY');
  useLedgerStore.setState({ truncatedCollections: { deals: true } } as never);
  let good = false;
  globalThis.fetch = (async () => good
    ? answer({ status: 'success', rows: [{ month: '2027-01', stageId: 'new', currency: 'JPY', count: 6000, expectedCents: 7000000, kind: 'expected' }] })
    : answer({ message: 'down' }, 500)) as typeof fetch;
  const view = render(<CrmForecastView deals={[]} stages={[{ id: 'new' }]} workspace={{ id: 'component-workspace' }} />);
  await waitFor(() => assert.match(screen.getByRole('alert').textContent!, /could not be read/));
  assert.equal((screen.getByRole('button', { name: /CSV/ }) as HTMLButtonElement).disabled, true);
  view.unmount();
  good = true;
  render(<CrmForecastView deals={[]} stages={[{ id: 'new' }]} workspace={{ id: 'component-workspace' }} />);
  await waitFor(() => assert.match(document.body.textContent!, /7,000,000/));
});
