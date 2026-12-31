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
import { draftStatus, partnerPrepareDrafts, stepView } from '../server/services/agentPrepare';
import { sandboxBatch } from '../server/db/pg/sandboxBatch';
import { CommitOutcomeUnknown } from '../server/db/pg/sql';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { formatMoney } from '../lib/moneyFormat';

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

test('TB-17 a JPY journal entry shows yen in USD books, never dollars', async () => {
  const { db, ws } = books();
  const actor = { user: OWNER, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)! };
  const drafted = await db.runTransaction(tx => prepareDraftStep(actor, db as never, tx as never, journalCreateCommand, {
    transaction: { workspaceId: ws, date: '2026-03-20', description: 'Paper and pens', currency: 'JPY', exchangeRate: 0.0067,
      lines: [{ accountId: `${ws}_exp`, amountCents: 20000 }, { accountId: `${ws}_cash`, amountCents: -20000 }] },
  }));
  const previewLines = drafted.preview.accounts ?? [];
  assert.deepEqual(previewLines.map(line => [line.currency, typeof line.baseAmountCents]), [['JPY', 'number'], ['JPY', 'number']]);
  const step = { id: 's1', position: 1, command: 'journal.create', input: {}, state: 'pending' as const, failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: { ...drafted.preview, allocatedIds: {} } };
  const view = stepView(step, { currency: 'USD', accountNames: new Map([[`${ws}_exp`, 'Office Supplies'], [`${ws}_cash`, 'Cash']]) });
  assert.ok(view.lines.includes(`Office Supplies: ${formatMoney(20000, 'JPY')}`), view.lines.join(' | '));
  assert.ok(view.lines.includes(`Cash: ${formatMoney(-20000, 'JPY')}`), view.lines.join(' | '));
  assert.equal(JSON.stringify(view).includes(formatMoney(20000, 'USD')), false, 'never prints the yen figure as dollars');
});

test('TB-17 a grant without books.read gets no posting line, account id or amount', async () => {
  const { db, ws } = books();
  const actor = { user: OWNER, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)! };
  const drafted = await db.runTransaction(tx => prepareDraftStep(actor, db as never, tx as never, journalCreateCommand, {
    transaction: { workspaceId: ws, date: '2026-03-20', description: 'Paper and pens', lines: [
      { accountId: `${ws}_exp`, amountCents: 1200 }, { accountId: `${ws}_cash`, amountCents: -1200 },
    ] },
  }));
  const draftId = 'dr_visibility';
  const step = { id: 's1', position: 1, command: 'journal.create', input: {}, state: 'pending', failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: { ...drafted.preview, submittedDraft: draftId } };
  (db as unknown as { pool: unknown }).pool = { query: async () => ({ rows: [step], rowCount: 1 }) };
  const grant = { id: 'grant-tb17', workspaceId: ws, personId: OWNER.uid, clientId: 'client-1', clientName: 'Test App', operations: ['drafts.prepare'] };
  const context = (operations: string[]) => ({
    workspaceId: ws, workspace: db.read(`workspaces/${ws}`), grant, client: { id: 'client-1' }, personId: OWNER.uid,
    role: 'owner', plan: 'pro', operations, grantOperations: operations, tokenScope: operations, budget: grant.operations,
  } as never);
  const draft = { id: draftId, requestHash: 'hash', sandboxId: 'sbx_visibility', createdAt: new Date().toISOString() };
  const blind = await draftStatus(db as never, context(['drafts.prepare']), draft);
  const blindStep = blind.steps![0];
  const blindText = JSON.stringify(blindStep);
  assert.equal(JSON.stringify(blindStep.lines), '[]', 'no posting lines without books.read');
  for (const secret of [`${ws}_exp`, `${ws}_cash`, '1200', formatMoney(1200, 'USD'), formatMoney(1200, 'USD').replace('$', '')]) {
    assert.equal(blindText.includes(secret), false, `no ${secret} without books.read`);
  }
  const reader = await draftStatus(db as never, context(['drafts.prepare', 'books.read']), draft);
  assert.match(reader.steps![0].lines.join(' | '), new RegExp(`Office Supplies: ${formatMoney(1200, 'USD').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(reader.steps![0].lines.join(' | '), /Cash: -\$12\.00/);
});

test('TB-17 draft account names come from the draft chart too', async () => {
  const { db, ws } = books();
  const draftAccountId = `${ws}_draft_equipment`;
  const memory = db as unknown as { forSandbox?: (id: string) => unknown; pool?: unknown; sandboxId?: string };
  memory.sandboxId = undefined;
  memory.forSandbox = (id: string) => ({
    sandboxId: id,
    collection: (name: string) => (name === 'chartAccounts'
      ? { where: () => ({ get: async () => ({ docs: [{ id: draftAccountId, data: () => ({ name: 'Draft Equipment' }) }] }) }) }
      : db.collection(name)),
  });
  const draftId = 'dr_chart';
  const step = { id: 's1', position: 1, command: 'journal.create', input: {}, state: 'pending', failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: { title: 'Create journal entry', lines: [], accounts: [{ accountId: draftAccountId, amountCents: 5000, currency: 'USD' }], submittedDraft: draftId } };
  memory.pool = { query: async () => ({ rows: [step], rowCount: 1 }) };
  const grant = { id: 'grant-tb17', workspaceId: ws, personId: OWNER.uid, clientId: 'client-1', clientName: 'Test App', operations: ['drafts.prepare', 'books.read'] };
  const context = {
    workspaceId: ws, workspace: db.read(`workspaces/${ws}`), grant, client: { id: 'client-1' }, personId: OWNER.uid,
    role: 'owner', plan: 'pro', operations: ['drafts.prepare', 'books.read'], grantOperations: ['drafts.prepare', 'books.read'], tokenScope: ['drafts.prepare', 'books.read'], budget: grant.operations,
  } as never;
  const view = await draftStatus(db as never, context, { id: draftId, requestHash: 'hash', sandboxId: 'sbx_chart', createdAt: new Date().toISOString() });
  const lines = view.steps![0].lines.join(' | ');
  assert.match(lines, /Draft Equipment: \$50\.00/, lines);
  assert.equal(lines.includes(draftAccountId), false, 'the id is replaced by the draft account name');
});

test('TB-17 a closed or expired draft sandbox falls back to the live account names', async () => {
  const { db, ws } = books();
  const memory = db as unknown as { forSandbox?: (id: string) => unknown; pool?: unknown; sandboxId?: string };
  memory.sandboxId = undefined;
  let overlayReads = 0;
  memory.forSandbox = (id: string) => { overlayReads += 1; throw Object.assign(new Error('Sandbox is missing, closed or expired'), { code: 5, sandboxId: id }); };
  const draftId = 'dr_closed_sandbox';
  const step = { id: 's1', position: 1, command: 'journal.create', input: {}, state: 'pending', failureReason: null, inverse: null,
    dependencies: [], recordIds: [], preview: { title: 'Create journal entry', lines: [], accounts: [{ accountId: `${ws}_exp`, amountCents: 5000, currency: 'USD' }], submittedDraft: draftId } };
  memory.pool = { query: async (sql: string) => (/sandbox\.sandboxes/.test(sql)
    ? { rows: [], rowCount: 0 }
    : { rows: [step], rowCount: 1 }) };
  const grant = { id: 'grant-tb17', workspaceId: ws, personId: OWNER.uid, clientId: 'client-1', clientName: 'Test App', operations: ['drafts.prepare', 'books.read'] };
  const context = {
    workspaceId: ws, workspace: db.read(`workspaces/${ws}`), grant, client: { id: 'client-1' }, personId: OWNER.uid,
    role: 'owner', plan: 'pro', operations: ['drafts.prepare', 'books.read'], grantOperations: ['drafts.prepare', 'books.read'], tokenScope: ['drafts.prepare', 'books.read'], budget: grant.operations,
  } as never;
  const view = await draftStatus(db as never, context, { id: draftId, requestHash: 'hash', sandboxId: '11111111-1111-4111-8111-111111111111', createdAt: new Date().toISOString() });
  const lines = view.steps![0].lines.join(' | ');
  assert.match(lines, /Office Supplies: \$50\.00/, lines);
  assert.equal(overlayReads, 0, 'an inactive draft sandbox is not read');
});

test('TB-17 an unknown commit outcome keeps the draft reservation', async () => {
  const { db, ws } = books();
  const grantId = 'grant-tb17-unknown';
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
  (db as unknown as Record<PropertyKey, unknown>)[sandboxBatch] = async () => { throw new CommitOutcomeUnknown(new Error('connection lost during commit')); };
  const context = {
    workspaceId: ws, workspace: db.read(`workspaces/${ws}`), grant, client: { id: 'client-1' }, personId: OWNER.uid,
    role: 'owner', plan: 'pro', operations: ['drafts.prepare'], grantOperations: ['drafts.prepare'], tokenScope: ['drafts.prepare'],
    budget: grant.budget,
  } as never;
  await assert.rejects(
    partnerPrepareDrafts(db as never, context, { steps: [{ action: 'customer.create', input: { customer: { name: 'Lost Answer Co' } } }] }, 'tb17-unknown-key'),
    (error: unknown) => error instanceof CommitOutcomeUnknown,
  );
  const drafts = ((db.read(`agentGrants/${grantId}`) as { drafts?: Array<{ id: string; requestHash?: string; sandboxId?: string }> } | undefined)?.drafts) ?? [];
  assert.equal(drafts.length, 1, 'the reservation and request hash stay when the commit outcome is unknown');
  assert.equal(typeof drafts[0].requestHash, 'string');
  assert.equal(typeof drafts[0].sandboxId, 'string');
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
