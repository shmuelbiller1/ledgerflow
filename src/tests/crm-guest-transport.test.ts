import './helpers/dom';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { useAuthStore } from '../stores/useAuthStore';
import { loadGuestCompany } from '../lib/guestCompany';
import { endGuestDatabase, guestRows, guestSession, writeGuestBatch } from '../lib/db/guestDatabase';
import { runNamedCommand } from '../lib/commandByName';

const initial = useAuthStore.getState();
afterEach(() => {
  useAuthStore.getState().setIsGuest(false);
  useAuthStore.setState(initial);
  endGuestDatabase();
  sessionStorage.clear();
});

function sample() {
  useAuthStore.setState({ user: null, isGuest: false });
  useAuthStore.getState().setIsGuest(true);
  loadGuestCompany();
}

const ctx = () => ({ workspaceId: 'guest', actorUid: 'owner-sample', sampleSession: guestSession() });

test('guest CRM refuses to remove a stage that still holds open deals, then saves it after the deal is gone', async () => {
  sample();
  const { guestCommandTransport } = await import('../services/commandTransportService');
  const keptStages = [{ id: 'new' }, { id: 'qualified' }, { id: 'proposal' }, { id: 'trial' }];
  const nextStages = [{ id: 'new' }, { id: 'qualified' }, { id: 'proposal' }];
  await guestCommandTransport.execute('crm.stages', { stages: keptStages }, ctx());
  const created = await guestCommandTransport.execute('crm.dealcreate', {
    deal: { title: 'Open sample deal', expectedAmountCents: 2500, currency: 'USD', expectedCloseDate: '2027-01-31', stage: 'trial' },
  }, ctx());
  const dealId = String((created.deal as { id: string }).id);

  await assert.rejects(
    () => guestCommandTransport.execute('crm.stages', { stages: nextStages }, ctx()),
    /The stage "trial" is used by 1 open deal\. Move them first\./,
  );
  assert.equal(guestRows('deals').some(row => row.id === dealId), true, 'the refused change keeps the open deal');
  assert.deepEqual((guestRows('workspaces')[0]?.data.crmStages as { stages?: unknown } | undefined)?.stages, keptStages);

  await guestCommandTransport.execute('crm.dealremove', { dealId }, ctx());
  const saved = await guestCommandTransport.execute('crm.stages', { stages: nextStages }, ctx());
  assert.deepEqual(saved.stages, nextStages);
  assert.equal(guestRows('deals').some(row => row.id === dealId), false);
});

test('guest CRM deal uses the sample books currency when no currency is sent', async () => {
  sample();
  const workspace = guestRows('workspaces')[0]!;
  writeGuestBatch([{ op: 'update', table: 'workspaces', id: workspace.id, data: { currency: 'EUR', defaultCurrency: 'EUR' } }], guestSession()!);
  const { guestCommandTransport } = await import('../services/commandTransportService');
  const created = await guestCommandTransport.execute('crm.dealcreate', {
    deal: { title: 'Book currency deal', expectedAmountCents: 2500, expectedCloseDate: '2027-01-31' },
  }, ctx());
  assert.equal((created.deal as { currency: string }).currency, 'EUR');
});

test('runNamedCommand uses the guest transport for sample commands without fetch', async () => {
  sample();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('fetch must not be called for the sample company'); }) as typeof fetch;
  try {
    const result = await runNamedCommand<{ deal: { id: string; title: string; currency: string } }>('crm.dealcreate', {
      deal: { title: 'Named guest deal', expectedAmountCents: 900, expectedCloseDate: '2027-03-31' },
    }, { workspaceId: 'guest', operationId: 'named-guest-deal' });
    assert.equal(result.deal.title, 'Named guest deal');
    assert.equal(result.deal.currency, String(guestRows('workspaces')[0]?.data.currency || ''));
    assert.equal(guestRows('deals').some(row => row.data.title === 'Named guest deal'), true);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('guest CRM repeats a lead or deal create with the same operationId as one save', async () => {
  sample();
  const { guestCommandTransport } = await import('../services/commandTransportService');
  const leadInput = { lead: { name: 'Repeated sample lead', companyName: 'One company' } };
  const firstLead = await guestCommandTransport.execute('crm.leadcreate', leadInput, { ...ctx(), operationId: 'same-lead-op' });
  const secondLead = await guestCommandTransport.execute('crm.leadcreate', leadInput, { ...ctx(), operationId: 'same-lead-op' });
  assert.equal((secondLead.lead as { id: string }).id, (firstLead.lead as { id: string }).id);
  assert.equal(guestRows('leads').filter(row => row.data.name === 'Repeated sample lead').length, 1);

  const dealInput = { deal: { title: 'Repeated sample deal', expectedAmountCents: 1200, currency: 'USD', expectedCloseDate: '2027-02-28' } };
  const firstDeal = await guestCommandTransport.execute('crm.dealcreate', dealInput, { ...ctx(), operationId: 'same-deal-op' });
  const secondDeal = await guestCommandTransport.execute('crm.dealcreate', dealInput, { ...ctx(), operationId: 'same-deal-op' });
  assert.equal((secondDeal.deal as { id: string }).id, (firstDeal.deal as { id: string }).id);
  assert.equal(guestRows('deals').filter(row => row.data.title === 'Repeated sample deal').length, 1);
});
