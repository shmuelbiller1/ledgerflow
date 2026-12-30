import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { chartAccountRegisterCommand } from '../server/commands/chartAccounts';
import { clearingAccountId, recordStripeInvoicePayment } from '../server/services/onlinePaymentService';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';

test('chartaccount.register refuses reserved automatic payment account IDs and invalid ID characters on run and preview', async () => {
  const db = new MemoryDb();
  const attackerWs = 'ws_attacker';
  const victimWs = 'ws_victim';
  seedWorkspace(db, attackerWs, { currency: 'USD', bypassBilling: true });
  seedWorkspace(db, victimWs, { currency: 'USD', bypassBilling: true });

  const req = fakeRequest(owner, {});
  const deps = runnerDependencies(db);

  for (const badId of [
    `${victimWs}_stripe_clearing`,
    `${victimWs}_customer_deposits`,
    `${attackerWs}_stripe_clearing`,
    `${victimWs}_stripe_clearing_abc123`,
    'bad/slash',
    'bad space',
  ]) {
    const runOutcome = await runRegisteredCommand(req, {
      definition: chartAccountRegisterCommand,
      workspaceId: attackerWs,
      input: { id: badId, name: 'Squatted Account', type: 'asset', code: '1999' },
    }, deps);
    assert.equal(runOutcome.ok, false, `run must reject ${badId}`);
    if (!runOutcome.ok) {
      assert.equal(runOutcome.status, 400);
      assert.equal(runOutcome.code, 'INVALID_INPUT');
    }

    const previewOutcome = await previewCommand(req, {
      definition: chartAccountRegisterCommand,
      workspaceId: attackerWs,
      input: { id: badId, name: 'Squatted Account', type: 'asset', code: '1999' },
    }, deps);
    assert.equal(previewOutcome.ok, false, `preview must reject ${badId}`);
    if (!previewOutcome.ok) {
      assert.equal(previewOutcome.status, 400);
    }
    assert.equal(db.read(`chartAccounts/${badId}`), undefined, `${badId} must not be created`);
  }

  // Ordinary integration-supplied IDs continue to work and still refuse duplicates with 409
  const okOutcome = await runRegisteredCommand(req, {
    definition: chartAccountRegisterCommand,
    workspaceId: attackerWs,
    input: { id: 'acc_integration_ok', name: 'Integration Cash', type: 'asset', code: '1050' },
  }, deps);
  assert.equal(okOutcome.ok, true);
  assert.equal(db.read('chartAccounts/acc_integration_ok')?.workspaceId, attackerWs);

  const dupOutcome = await runRegisteredCommand(req, {
    definition: chartAccountRegisterCommand,
    workspaceId: victimWs,
    input: { id: 'acc_integration_ok', name: 'Clash', type: 'asset', code: '1050' },
  }, deps);
  assert.equal(dupOutcome.ok, false);
  if (!dupOutcome.ok) assert.equal(dupOutcome.status, 409);
});

test('onlinePaymentService never reuses foreign-owned deterministic clearing or customer-deposits account IDs', async () => {
  const db = new MemoryDb();
  const attackerWs = 'ws_attacker';
  const victimWs = 'ws_victim';
  seedWorkspace(db, attackerWs, { currency: 'USD' });
  seedWorkspace(db, victimWs, { currency: 'USD', timezone: 'UTC' });

  // Simulate pre-existing foreign rows squatting the deterministic IDs
  db.seed(`chartAccounts/${victimWs}_stripe_clearing`, {
    id: `${victimWs}_stripe_clearing`,
    workspaceId: attackerWs,
    name: 'Foreign Clearing',
    type: 'asset',
    code: '1015',
  });
  db.seed(`chartAccounts/${victimWs}_customer_deposits`, {
    id: `${victimWs}_customer_deposits`,
    workspaceId: attackerWs,
    name: 'Foreign Deposits',
    type: 'liability',
    code: '2150',
  });

  // Victim workspace has A/R and Revenue accounts and an invoice of 10,000 cents
  db.seed(`chartAccounts/${victimWs}_ar`, {
    id: `${victimWs}_ar`, workspaceId: victimWs, name: 'Accounts Receivable', code: '1200', type: 'asset', subtype: 'receivable', category: 'Current Assets',
  });
  db.seed(`chartAccounts/${victimWs}_rev`, {
    id: `${victimWs}_rev`, workspaceId: victimWs, name: 'Sales Revenue', code: '4000', type: 'revenue', category: 'Revenue',
  });
  db.seed(`invoices/${victimWs}_inv1`, {
    id: `${victimWs}_inv1`,
    workspaceId: victimWs,
    number: 'INV-100',
    customerId: 'cust_1',
    customerName: 'Harbor Cafe',
    amountCents: 10_000,
    amountPaidCents: 0,
    currency: 'USD',
    status: 'sent',
    date: '2026-12-10',
    dueDate: '2026-12-30',
  });

  // clearingAccountId allocates a workspace-owned account and reuses it on repeat calls
  const resolved = await clearingAccountId(db as unknown as Firestore, victimWs);
  assert.notEqual(resolved, `${victimWs}_stripe_clearing`, 'must not return foreign-owned account ID');
  assert.equal(db.read(`chartAccounts/${resolved}`)?.workspaceId, victimWs);
  assert.equal(db.read(`chartAccounts/${victimWs}_stripe_clearing`)?.workspaceId, attackerWs, 'foreign row untouched');
  assert.equal(await clearingAccountId(db as unknown as Firestore, victimWs), resolved, 'repeat call reuses victim clearing account');

  // An online overpayment books cleanly using victim-owned clearing and Customer Deposits accounts
  const result = await recordStripeInvoicePayment(
    db as unknown as Firestore,
    'evt_overpay_1',
    'checkout.session.completed',
    {
      id: 'cs_overpay_1',
      payment_status: 'paid',
      amount_total: 12_500,
      currency: 'usd',
      payment_intent: 'pi_overpay_1',
      metadata: { invoiceId: `${victimWs}_inv1`, workspaceId: victimWs, railSelectionVersion: '1', rail: 'card' },
    },
  );
  assert.equal(result.status, 'recorded');
  if (result.status === 'recorded') {
    assert.equal(result.overpaidCents, 2_500);
  }
  const victimAccounts = db.entries('chartAccounts').filter(e => e.data.workspaceId === victimWs);
  const victimDeposits = victimAccounts.find(e => /customer deposits/i.test(String(e.data.name || '')));
  assert.ok(victimDeposits, 'victim workspace gets its own Customer Deposits account');
  assert.notEqual(victimDeposits.id, `${victimWs}_customer_deposits`);
  assert.equal(db.read(`chartAccounts/${victimWs}_customer_deposits`)?.workspaceId, attackerWs, 'foreign deposits row untouched');
});
