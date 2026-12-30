/**
 * TB-17 (#2086): drafts and words. Each test is a reproduction of one point, with invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryDb } from './helpers/commandTestUtils';
import { prepareDraftStep } from '../server/commands/sandboxStepCommands';
import { paymentReceiveCommand, paymentCreditApplyCommand } from '../server/commands/payments';
import { journalCreateCommand } from '../server/commands/ledger';
import { createPaymentInTransaction } from '../server/services/paymentService';
import { findActions } from '../server/services/actionSearch';
import { stepCommand, stepCommandNames } from '../server/services/agentOperations';
import { runComparePeriods } from '../areas/reports/server';
import { partnerPrepareDrafts } from '../server/services/agentPrepare';
import { sandboxBatch } from '../server/db/pg/sandboxBatch';
import { CommandRefusal } from '../server/utils/commandExecutor';

const OWNER = { uid: 'owner-1', email: 'owner@example.test', aal: 'aal2' } as const;

function books(ws = 'ws-tb17') {
  const db = new MemoryDb();
  (db as unknown as { sandboxId?: string }).sandboxId = 'sbx-tb17';
  db.seed(`workspaces/${ws}`, {
    uid: OWNER.uid, name: 'TB-17 Books', currency: 'USD', members: [OWNER.uid], roles: { [OWNER.uid]: 'owner' },
    defaultAccountMappings: { ar: `${ws}_ar` },
  });
  for (const [key, name, type, category, extra] of [
    ['bank', 'Bank', 'asset', 'Cash', { subtype: 'bank' }],
    ['cash', 'Cash', 'asset', 'Cash', { subtype: 'cash' }],
    ['ar', 'Receivables', 'asset', 'Receivables', {}],
    ['sales', 'Sales', 'income', 'Revenue', {}],
    ['exp', 'Office Supplies', 'expense', 'Expense', {}],
    ['returns', 'Sales Returns', 'income', 'Returns', {}],
    ['custdep', 'Customer Deposits', 'liability', 'Liabilities', { subtype: 'customer_deposits' }],
  ] as Array<[string, string, string, string, Record<string, unknown>]>) {
    db.seed(`chartAccounts/${ws}_${key}`, { id: `${ws}_${key}`, workspaceId: ws, code: key, name, type, category, ...extra });
  }
  db.seed(`customers/${ws}_c`, { id: `${ws}_c`, workspaceId: ws, name: 'Bluebird Cycles' });
  return { db, ws };
}

test('TB-17 a waiting payment says plainly what it will do, never "recorded"', async () => {
  const { db, ws } = books();
  const actor = { user: OWNER, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)! };
  const draft = await db.runTransaction(tx => prepareDraftStep(actor, db as never, tx as never, paymentReceiveCommand, {
    amountCents: 20000, paymentDate: '2026-03-05', cashAccountId: `${ws}_bank`, customerId: `${ws}_c`,
  }));
  assert.doesNotMatch(draft.preview.title, /recorded/i);
  assert.match(draft.preview.title, /Receive \$200\.00 from Bluebird Cycles/);
});

test('TB-17 a waiting credit application names the action, not the command name or an internal id', async () => {
  const { db, ws } = books();
  db.seed(`invoices/${ws}_inv`, { id: `${ws}_inv`, workspaceId: ws, customerId: `${ws}_c`, customerName: 'Bluebird Cycles', number: 'INV-1',
    date: '2026-03-01', dueDate: '2026-04-01', status: 'sent', currency: 'USD', exchangeRate: 1, amountCents: 10000, amountPaidCents: 0 });
  db.seed(`creditNotes/${ws}_cn`, { id: `${ws}_cn`, workspaceId: ws, customerId: `${ws}_c`, customerName: 'Bluebird Cycles', number: 'CN-1',
    date: '2026-03-01', status: 'open', currency: 'USD', exchangeRate: 1, amountCents: 5000, remainingCents: 5000, refundedCents: 0 });
  db.seed(`transactions/${ws}_invtx`, { id: `${ws}_invtx`, workspaceId: ws, date: '2026-03-01', status: 'posted', type: 'actual', currency: 'USD', exchangeRate: 1,
    totalAmountCents: 10000, lines: [{ accountId: `${ws}_ar`, amountCents: 10000 }, { accountId: `${ws}_sales`, amountCents: -10000 }],
    metadata: { type: 'invoice-accrual', invoiceId: `${ws}_inv` } });
  db.seed(`transactions/${ws}_cntx`, { id: `${ws}_cntx`, workspaceId: ws, date: '2026-03-01', status: 'posted', type: 'actual', currency: 'USD', exchangeRate: 1,
    totalAmountCents: 5000, lines: [{ accountId: `${ws}_ar`, amountCents: -5000 }, { accountId: `${ws}_returns`, amountCents: 5000 }],
    metadata: { type: 'credit-note-issuance', creditNoteId: `${ws}_cn` } });
  const actor = { user: OWNER, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)! };
  const draft = await db.runTransaction(tx => prepareDraftStep(actor, db as never, tx as never, paymentCreditApplyCommand, {
    kind: 'customer', creditId: `${ws}_cn`, documentId: `${ws}_inv`, amountCents: 5000, date: '2026-03-05',
  }));
  assert.notEqual(draft.preview.title, 'payment.creditapply');
  assert.doesNotMatch(draft.preview.title, /creditapply|\bcn\b/i);
  assert.match(draft.preview.title, /Apply \$50\.00 of a credit note/);
});

test('TB-17 a refused prepare leaves no empty draft behind', async () => {
  const { db, ws } = books();
  const grantId = 'grant-tb17';
  const grant = {
    id: grantId, workspaceId: ws, personId: OWNER.uid, personEmail: OWNER.email, clientId: 'client-1', clientName: 'Test App',
    status: 'active', tokenVersion: 1, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    operations: ['drafts.prepare'], budget: { requestsPerDay: 100, evidencePerDay: 10, proposalsPerDay: 10 }, openSandboxId: '11111111-1111-4111-8111-111111111111',
  };
  db.seed(`agentGrants/${grantId}`, grant);
  (db as unknown as { pool: unknown }).pool = {
    query: async (sql: string) => (/sandbox\.sandboxes/.test(sql)
      ? { rows: [{ id: grant.openSandboxId, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), pending: 0, app: null }], rowCount: 1 }
      : { rows: [], rowCount: 0 }),
  };
  (db as unknown as Record<PropertyKey, unknown>)[sandboxBatch] = async () => { throw new CommandRefusal('Refused test prepare', 409, 'TEST_REFUSAL'); };
  const context = {
    workspaceId: ws, workspace: db.read(`workspaces/${ws}`), grant, client: { id: 'client-1' }, personId: OWNER.uid,
    role: 'owner', plan: 'pro', operations: ['drafts.prepare'], grantOperations: ['drafts.prepare'], tokenScope: ['drafts.prepare'],
    budget: grant.budget,
  } as never;
  await assert.rejects(
    partnerPrepareDrafts(db as never, context, { steps: [{ action: 'customer.create', input: { customer: { name: 'Refused Co' } } }] }, 'tb17-refused-key'),
  );
  const drafts = ((db.read(`agentGrants/${grantId}`) as { drafts?: Array<{ id: string }> } | undefined)?.drafts) ?? [];
  assert.deepEqual(drafts, [], 'nothing is left waiting for a person');
});

test('TB-17 a draft that needs a new look says why', async () => {
  const mod = await import('../server/services/agentPrepare') as unknown as { stepView?: (step: unknown) => { reason?: string } };
  assert.equal(typeof mod.stepView, 'function');
  const view = mod.stepView!({
    id: 's1', position: 1, command: 'customer.create', input: {}, state: 'needs-recheck', failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: { title: 'Create customer Bluebird Cycles', lines: [] },
  });
  assert.match(view.reason ?? '', /books changed/i);
});

test('TB-17 tryOut shows the posting lines it would make, with account names and money', async () => {
  const { db, ws } = books();
  const actor = { user: OWNER, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)! };
  const drafted = await db.runTransaction(tx => prepareDraftStep(actor, db as never, tx as never, journalCreateCommand, {
    transaction: { workspaceId: ws, date: '2026-03-20', description: 'Paper and pens', lines: [
      { accountId: `${ws}_exp`, amountCents: 1200 }, { accountId: `${ws}_cash`, amountCents: -1200 },
    ] },
  }));
  const step = { id: 's1', position: 1, command: 'journal.create', input: {}, state: 'pending', failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: drafted.preview };
  const mod = await import('../server/services/agentPrepare') as unknown as {
    stepView?: (row: unknown, options?: { currency?: string; accountNames?: ReadonlyMap<string, string> }) => { lines: string[]; stepId: string; status: string };
  };
  assert.equal(typeof mod.stepView, 'function');
  const view = mod.stepView!(step, { currency: 'USD', accountNames: new Map([[`${ws}_exp`, 'Office Supplies'], [`${ws}_cash`, 'Cash']]) });
  const { stepId: _id, status: _status, ...tryOutView } = view;
  assert.match(JSON.stringify(tryOutView), /Office Supplies.*\$12\.00/);
  assert.match(JSON.stringify(tryOutView), /Cash.*-\$12\.00/);
});

test('TB-17 find_action matches close plain words too', () => {
  const commands = stepCommandNames().map(stepCommand);
  const first = (words: string) => findActions(commands, words)[0]?.name;
  assert.equal(first('invoce'), 'invoice.create');
  assert.equal(first('custmer'), 'customer.create');
  assert.equal(first('recieve payment'), 'payment.receive');
  assert.equal(first('quotationn'), 'estimate.save');
  assert.equal(first('refnd customer'), 'payment.creditrefund');
});

test('TB-17 an omitted payment method is bank transfer for a bank account, never cash', async () => {
  const { db, ws } = books();
  const payment = (cashAccountId: string) => db.runTransaction(tx => createPaymentInTransaction(db as never, tx as never, {
    workspaceId: ws, uid: OWNER.uid, paymentDate: '2026-03-05', amountCents: 20000, cashAccountId, customerId: `${ws}_c`, allocations: [],
  }));
  const bank = await payment(`${ws}_bank`);
  assert.equal(bank.payment.paymentMethod, 'bank_transfer');
  assert.equal(bank.payment.method, 'bank_transfer');
  const till = await payment(`${ws}_cash`);
  assert.equal(till.payment.paymentMethod, 'cash');
  assert.equal(till.payment.method, 'cash');
});

test('TB-17 compare periods uses the real party, not a journal description', async () => {
  const db = new MemoryDb();
  const ws = 'ws-compare-tb17';
  db.seed('chartAccounts/sales', { id: 'sales', workspaceId: ws, name: 'Sales', type: 'income', category: 'Revenue' });
  db.seed('chartAccounts/rent', { id: 'rent', workspaceId: ws, name: 'Rent', type: 'expense', category: 'Expense' });
  db.seed('chartAccounts/ar', { id: 'ar', workspaceId: ws, name: 'Receivables', type: 'asset', category: 'Receivables' });
  db.seed('chartAccounts/cash', { id: 'cash', workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash' });
  db.seed('customers/c1', { id: 'c1', workspaceId: ws, name: 'Bluebird Cycles' });
  db.seed('transactions/sale-march', { id: 'sale-march', workspaceId: ws, date: '2026-03-10', status: 'completed', type: 'actual', currency: 'USD',
    description: 'Invoice INV-1', metadata: { customerId: 'c1' }, totalAmountCents: 50000,
    lines: [{ accountId: 'ar', amountCents: 50000 }, { accountId: 'sales', amountCents: -50000 }] });
  db.seed('transactions/sale-april', { id: 'sale-april', workspaceId: ws, date: '2026-04-10', status: 'completed', type: 'actual', currency: 'USD',
    description: 'Invoice INV-2', metadata: { customerId: 'c1' }, totalAmountCents: 70000,
    lines: [{ accountId: 'ar', amountCents: 70000 }, { accountId: 'sales', amountCents: -70000 }] });
  db.seed('transactions/rent-march', { id: 'rent-march', workspaceId: ws, date: '2026-03-11', status: 'completed', type: 'actual', currency: 'USD',
    description: 'March rent adjustment', totalAmountCents: 10000,
    lines: [{ accountId: 'rent', amountCents: 10000 }, { accountId: 'cash', amountCents: -10000 }] });
  db.seed('transactions/rent-april', { id: 'rent-april', workspaceId: ws, date: '2026-04-11', status: 'completed', type: 'actual', currency: 'USD',
    description: 'April rent adjustment', totalAmountCents: 12000,
    lines: [{ accountId: 'rent', amountCents: 12000 }, { accountId: 'cash', amountCents: -12000 }] });
  const answer = await runComparePeriods(db as never, { workspaceId: ws, workspace: { id: ws, currency: 'USD' }, currency: 'USD' }, {
    startDate: '2026-04-01', endDate: '2026-04-30', previousStartDate: '2026-03-01', previousEndDate: '2026-03-31',
  });
  assert.ok(answer.byParty.some(row => row.partyName === 'Bluebird Cycles'), JSON.stringify(answer.byParty));
  assert.ok(answer.byParty.some(row => row.partyName === 'Unassigned'), JSON.stringify(answer.byParty));
  assert.equal(answer.byParty.some(row => /rent adjustment|Invoice INV/.test(row.partyName)), false, JSON.stringify(answer.byParty));
});
