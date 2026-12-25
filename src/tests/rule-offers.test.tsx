/** One press makes a repeated correction a rule (OPEN-3507 of #1067, docs/PLAN.md §22). */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FloDraftSteps } from '../components/intelligence/FloDraftSteps';
import { forgetKeptLists } from '../lib/keptLists';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';

const savedFetch = globalThis.fetch;
afterEach(() => { cleanup(); forgetKeptLists(); useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] }); globalThis.fetch = savedFetch; });
const offer = { command: 'bill.create', subject: 'vendorId:v1', field: 'accountId', value: 'a-phone', times: 2, subjectName: 'Northwind', valueName: 'Phone expense' };

/** Accepts the only draft in the chat; the list is read again afterwards, without the offer. */
async function acceptOne(status = 200) {
  const made: unknown[] = [];
  let state = 'pending';
  setComponentWorkspace('owner');
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const review = () => ({ id: 'box', revision: 'r1', steps: [{ id: 's1', command: 'bill.create', state, failureReason: null, preview: { title: 'Bill 12', lines: [] } }] });
    if (url.includes('assistant.makerule')) { made.push(JSON.parse(String(init?.body))); return status === 200 ? Response.json({ status: 'success', data: { value: 'a-phone' } }) : Response.json({ message: 'no' }, { status }); }
    if (url.endsWith('/accept')) { state = 'accepted'; return Response.json({ ...review(), ruleOffers: [offer] }); }
    return Response.json(review());
  }) as typeof fetch;
  const Chat = () => { const [tick, setTick] = React.useState(0); return <FloDraftSteps base="/api/v1/workspaces/w/sandboxes" sandboxId="box" tick={tick} currency="USD" onChanged={() => setTick(n => n + 1)} />; };
  render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
  await screen.findByText('Always use Phone expense for Northwind?');
  return made;
}

test('the offer stays after the list is read again, and one press saves exactly that rule', async () => {
  const made = await acceptOne();
  assert.equal(made.length, 0, 'asking saves nothing');
  fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }));
  await screen.findByText('Rule saved: Phone expense for Northwind.');
  assert.match(JSON.stringify(made), /"command":"bill.create","subject":"vendorId:v1","field":"accountId","value":"a-phone"/);
});

test('"Not now" closes it and saves nothing; when saving fails the offer stays', async () => {
  const made = await acceptOne();
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  assert.equal(screen.queryByText('Always use Phone expense for Northwind?'), null);
  assert.equal(made.length, 0);
  cleanup(); forgetKeptLists();
  const tried = await acceptOne(500);
  const button = screen.getByRole('button', { name: 'Make it a rule' }) as HTMLButtonElement;
  fireEvent.click(button);
  assert.equal(button.disabled, true, 'no second press while saving');
  await new Promise(done => setTimeout(done, 50));
  assert.ok(tried.length >= 1);
  assert.ok(screen.getByText('Always use Phone expense for Northwind?'));
});
