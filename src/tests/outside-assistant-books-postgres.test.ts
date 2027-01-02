/**
 * #1470 E11/E12 (docs/PLAN.md §21): an outside assistant reads the books in full and prepares work with Flo's own list of
 * actions. On the real database and the real routes: what stays hidden, whose books, who may, and that nothing is recorded
 * until a person accepts.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import type { PartnerRun } from '../lib/agentPartnerContract';
import { consentAgentGrant, publicGrantView, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { createConnectionKey } from '../server/auth/connectionKey';
import { setAgentRecording } from '../server/services/partnerRecording';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { stepsOf } from '../server/db/pg/sandboxReviewStore';
import { PARTNER_OPERATION_NAMES, type PartnerBooksShape, type PartnerLeft } from '../lib/agentPartnerContract';
import { withJournalFields } from '../lib/sandboxReviewContract';
import { ownPageFromLink } from '../lib/ownPages';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
interface Step { title?: string; stepId: string; action: string; status: string; changedByPerson?: true }
interface Answer {
  code?: string; kind?: string; id?: string; decision?: string; next: string; left: PartnerLeft; books: PartnerBooksShape; draftId: string; sandboxId: string; reviewUrl: string; created: boolean; recorded: boolean; steps: Step[];
  details: { step?: number; field?: string }; result: { booksCurrency?: string };
  actions: Array<{ action: string; description: string; inputSchema: { properties: Record<string, unknown> } }>;
}

describe('Outside assistant: read the books and prepare work (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_ob_${tag}`; const otherWs = `ws_ox_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let token = ''; let readerless = ''; let grantId = ''; let chainWs = '';
  let savedEnv: Record<string, string | undefined> = {};

  const post = async (path: string, body: unknown, use = token, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${use}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers }, body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as Answer };
  };
  const status = async (id: string) => (await (await fetch(`${base}/api/v1/agent/v1/status/${id}`, { headers: { Authorization: `Bearer ${token}` } })).json()) as Answer;
  const prepare = (steps: unknown[], key: string, use = token) => post('/drafts', { steps }, use, { 'Idempotency-Key': key });
  const connect = async (clientId: string, operations: readonly string[], workspaceId = ws, more: object = {}) => {
    const made = await consentAgentGrant(db, workspaceId, { uid: owner, email: `owner_${tag}@outsidebooks.test` }, { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations, ...more } as unknown as Parameters<typeof consentAgentGrant>[3]);
    return { id: made.grant.id, token: (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token };
  };
  const count = async (table: string) => Number((await db.pool.query(`select count(*) as n from public."${table}" where workspace_id = $1`, [ws])).rows[0].n);
  const entry = (amountCents: number, description = 'Paper and pens') => ({
    action: 'journal.create',
    input: { transaction: { date: '2026-03-20', description, lines: [{ accountId: `${ws}_exp`, amountCents }, { accountId: `${ws}_cash`, amountCents: -amountCents }] } },
  });

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, LF_IP_RATE_LIMIT_MAX: process.env.LF_IP_RATE_LIMIT_MAX, APP_URL: process.env.APP_URL };
    setTestEnv('outsidebooks');
    process.env.SESSION_SECRET = 'test-outside-books-session-secret-00000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    // this file asks the door to refuse a great many things in one minute; the per-IP ceiling counts refusals
    process.env.LF_IP_RATE_LIMIT_MAX = '2000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@outsidebooks.test`);
    for (const id of [ws, otherWs]) {
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner' });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
      await db.collection('vendors').doc(`${id}_v`).set({
        id: `${id}_v`, workspaceId: id, name: 'Harbor Print Shop', status: 'active', taxId: '12-3456789',
        bankDetails: { accountNumber: '4455667788' }, notes: 'Pay to 4455667788 please',
      });
    }
    await db.collection('bankLines').doc(`${ws}_line`).set({
      id: `${ws}_line`, workspaceId: ws, accountId: `${ws}_cash`, date: '2026-03-11', amountCents: -2500, currency: 'USD', status: 'pending',
      description: 'TRANSFER GB29 NWBK 6016 1331 9268 19 REF 9876543210', dedupeKey: 'hidden-key',
    });
    await db.collection('transactions').doc(`${ws}_tx`).set({
      id: `${ws}_tx`, workspaceId: ws, date: '2026-03-12', status: 'completed', description: 'Ink, card 4111 1111 1111 1111',
      lines: [{ accountId: `${ws}_exp`, amountCents: 40000 }, { accountId: `${ws}_cash`, amountCents: -40000 }],
    });
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
    ({ id: grantId, token } = await connect('books-app', PARTNER_OPERATION_NAMES));
    ({ token: readerless } = await connect('totals-app', ['reports.read']));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[ws, otherWs, chainWs]]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'journalEntries', 'vendors', 'customers', 'invoices', 'payments', 'paymentAllocations', 'numberingSeries', 'bankLines', 'notifications', 'supportMessages', 'supportTickets', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, otherWs, chainWs]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('it reads records, and never sees a tax number, bank details or a full number inside typed text', async () => {
    const lines = await post('/books/list', { collection: 'bankLines' });
    assert.equal(lines.status, 200, lines.text);
    assert.equal(lines.json.result.booksCurrency, 'USD');
    assert.match(lines.text, /"amountCents":-2500/);
    const vendor = await post('/books/get', { collection: 'vendors', id: `${ws}_v` });
    assert.equal(vendor.status, 200, vendor.text);
    assert.match(vendor.text, /Harbor Print Shop/);
    const refusedDates = await post('/books/report', { report: 'balance-sheet', params: { startDate: '2026-01-01' } });
    assert.equal(refusedDates.status, 400);
    assert.match(refusedDates.text, /This report takes: .*endDate/, 'a refusal says what the report does take');
    const accountsRead = await post('/books/list', { collection: 'chartAccounts' });
    assert.equal(accountsRead.status, 200);
    assert.doesNotMatch(accountsRead.text, /"balanceCents"/, 'the number kept on an account row is not its balance');
    const ledger = await post('/books/report', { report: 'general-ledger', params: { startDate: '2026-01-01', endDate: '2026-12-31' } });
    assert.equal(ledger.status, 200, ledger.text);
    assert.match(ledger.text, /Ink, card …1111/);
    for (const answer of [lines, vendor, ledger]) {
      assert.doesNotMatch(answer.text, /12-3456789|4455667788|6016 1331|9876543210|4111 1111|hidden-key|bankDetails|taxId/);
    }
  });

  test('a hidden number cannot be guessed with a filter, an order or a search', async () => {
    for (const filters of [[{ field: 'taxId', op: '==', value: '12-3456789' }], [{ field: 'notes', op: '==', value: 'Pay to 4455667788 please' }]]) {
      const answer = await post('/books/list', { collection: 'vendors', filters });
      assert.ok(answer.status >= 400 && answer.status < 500, `${JSON.stringify(filters)}: ${answer.text}`);
    }
    assert.equal((await post('/books/list', { collection: 'bankLines', filters: [{ field: 'description', op: '>=', value: 'T' }] })).status >= 400, true);
    for (const words of ['4455667788', '9876543210', '12-3456789', '6016 1331']) {
      const found = await post('/books/search', { text: words, collections: ['vendors', 'bankLines', 'transactions'] });
      assert.doesNotMatch(found.text, new RegExp(`${ws}_(v|line|tx)`), words);
    }
    assert.match((await post('/books/search', { text: 'Harbor' })).text, new RegExp(`${ws}_v`));
  });

  test('it stays in its own books and in what its owner ticked', async () => {
    const foreign = await post('/books/get', { collection: 'vendors', id: `${otherWs}_v` });
    assert.equal(foreign.status, 404, foreign.text);
    assert.doesNotMatch((await post('/books/list', { collection: 'vendors' })).text, new RegExp(otherWs));
    assert.ok((await post('/books/list', { collection: 'employees' })).status >= 400);
    assert.equal((await post('/books/other', {})).status, 404);
    for (const [path, body] of [['/books/list', { collection: 'vendors' }], ['/actions/find', { words: 'invoice' }]] as const) {
      const refused = await post(path, body, readerless);
      assert.equal(refused.status, 403, refused.text);
      assert.equal(refused.json.code, 'OPERATION_NOT_GRANTED');
    }
    assert.equal((await prepare([entry(100)], 'totals-0001', readerless)).status, 403);
  });

  test('it finds an action by plain words, and never one that a person must do', async () => {
    const found = await post('/actions/find', { words: 'new customer' });
    assert.equal(found.status, 200, found.text);
    assert.equal(found.json.actions[0].action, 'customer.create');
    assert.ok(found.json.actions[0].inputSchema.properties.customer);
    const journal = (await post('/actions/find', { words: 'journal entry', limit: 5 })).json.actions.find(row => row.action === 'journal.create');
    assert.ok(journal);
    assert.doesNotMatch(JSON.stringify(journal), /workspaceId/, 'the books are known: it is never asked for their id');
    for (const words of ['run payroll', 'close period', 'delete customer', 'reopen the month', 'employee']) {
      const names = (await post('/actions/find', { words, limit: 5 })).json.actions.map(row => row.action);
      assert.equal(names.some(name => /^(payroll|period|employee|query)\.|\.(delete|remove)$/.test(name)), false, `${words}: ${names.join()}`);
    }
    for (const action of ['payroll.run', 'period.close', 'customer.delete', 'workspace.settings', 'employee.create', 'nothing.here']) {
      const refused = await prepare([{ action, input: {} }], `refused-${action}`);
      assert.equal(refused.status, 403, `${action}: ${refused.text}`);
    }
  });

  let first: Answer;
  test('it prepares several actions at once: one draft with its name, nothing in the books', async () => {
    const before = [await count('transactions'), await count('customers')];
    const made = await prepare([{ action: 'customer.create', input: { customer: { name: 'Lakeside Bakery' } } }, entry(1250)], 'prepare-0001');
    assert.equal(made.status, 201, made.text);
    first = made.json;
    assert.equal(first.recorded, false);
    assert.equal(first.steps.length, 2);
    assert.ok(first.steps.every(step => step.status === 'awaiting_person_review'));
    assert.ok(String(first.reviewUrl).startsWith(`${base}/?sandboxId=`), first.reviewUrl);
    assert.deepEqual([await count('transactions'), await count('customers')], before);
    const steps = await stepsOf(db.pool, first.sandboxId);
    assert.ok(steps.every(step => step.preview.submittedApp === 'App books-app' && step.preview.submittedDraft === first.draftId));
  });

  test('the same work sent again, one after the other or at the same moment, is there once', async () => {
    const again = await prepare([{ action: 'customer.create', input: { customer: { name: 'Lakeside Bakery' } } }, entry(1250)], 'prepare-0001');
    assert.equal(again.status, 200, again.text);
    assert.equal(again.json.created, false);
    assert.deepEqual(again.json.steps, first.steps);
    const other = await prepare([entry(9999)], 'prepare-0001');
    assert.equal(other.status, 409, other.text);
    assert.equal(other.json.code, 'IDEMPOTENCY_CONFLICT');
    const both = await Promise.all([prepare([entry(777)], 'prepare-race'), prepare([entry(777)], 'prepare-race')]);
    for (const answer of both.filter(row => row.status < 300)) assert.equal(answer.json.draftId, both.find(row => row.status < 300)!.json.draftId);
    assert.ok(both.some(row => row.status < 300), both.map(row => row.text).join('\n'));
    const { rows } = await db.pool.query(`select count(*)::int as n from sandbox."sandboxSteps" t join sandbox.sandboxes s on s.id = t.sandbox_id where s.workspace_id = $1 and t.input::text ~ '"amountCents": 777[,}]'`, [ws]);
    assert.equal(rows[0].n, 1);
    const notices = await db.pool.query(`select count(*)::int as n from public."notifications" where workspace_id = $1 and data->>'kind' = 'draft.ready'`, [ws]);
    assert.equal(notices.rows[0].n, 1, 'one notice a day, however often it adds');
  });

  test('one bad step refuses the whole call and says which; private numbers are for a person', async () => {
    const steps = (await stepsOf(db.pool, first.sandboxId)).length;
    const draftsCount = async () => ((await db.collection('agentGrants').doc(grantId).get()).data()?.drafts ?? []).length;
    const draftsBefore = await draftsCount();
    const bad = await prepare([entry(100), { action: 'journal.create', input: { transaction: { date: '2026-03-20', description: 'Unbalanced', lines: [{ accountId: `${ws}_exp`, amountCents: 5 }, { accountId: `${ws}_cash`, amountCents: -4 }] } } }], 'prepare-bad1');
    assert.ok(bad.status >= 400 && bad.status < 500, bad.text);
    assert.equal(bad.json.details.step, 1, bad.text);
    const elsewhere = entry(100);
    const foreign = await prepare([{ ...elsewhere, input: { transaction: { ...elsewhere.input.transaction, workspaceId: otherWs } } }], 'prepare-bad3');
    assert.equal(foreign.status, 422, foreign.text);
    assert.equal(foreign.json.details.field, 'transaction.workspaceId');
    const secret = await prepare([{ action: 'vendor.create', input: { vendor: { name: 'North Pier Tools', taxId: '98-7654321' } } }], 'prepare-bad2');
    assert.equal(secret.status, 422, secret.text);
    assert.equal(secret.json.details.field, 'vendor.taxId');
    assert.doesNotMatch(secret.text, /98-7654321/);
    assert.equal((await stepsOf(db.pool, first.sandboxId)).length, steps);
    assert.equal(await draftsCount(), draftsBefore, 'a refused prepare leaves no empty draft behind');
  });

  test('the app cannot accept its own work; when the person does, the entry says which app prepared it', async () => {
    const { resolveAgentGrantContext, verifyAgentAccessToken, agentRequestUser } = await import('../server/auth/agentGrant');
    const context = await resolveAgentGrantContext(db, verifyAgentAccessToken(token)!);
    const scope = { workspaceId: ws, sandboxId: first.sandboxId };
    const journal = first.steps[1].stepId;
    const asPerson = { user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as never;
    const { revision } = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
    await assert.rejects(reviewSandbox({ user: agentRequestUser(context), headers: {} } as never, scope, { kind: 'accept', stepIds: [journal], revision }, db), { code: 'PARTNER_CANNOT_COMMIT' });
    await assert.rejects(reviewSandbox({ user: agentRequestUser(context), headers: {} } as never, scope, { kind: 'add-batch', steps: [{ command: 'period.close', input: {} }], draftId: 'dr_x' }, db), { code: 'PARTNER_CANNOT_COMMIT' });
    const done = await reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [journal], revision }, db);
    assert.equal(done.outcome, 'accepted');
    const { rows } = await db.pool.query(`select data->'entryOrigin' as origin from public."transactions" where workspace_id = $1 and data->>'description' = 'Paper and pens'`, [ws]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].origin.via, 'app_draft');
    assert.equal(rows[0].origin.app, 'App books-app');
    const view = await status(first.draftId);
    assert.equal(view.kind, 'draft');
    assert.deepEqual(view.steps.map(step => step.status), ['awaiting_person_review', 'accepted']);
  });

  test('drafts that build on each other are accepted one after the other, without a question about nothing', async () => {
    const id = `ws_oc_${tag}`;
    await makeWorkspace(db, id, 'Cycle workshop', owner, { [owner]: 'owner' });
    chainWs = id;
    const { token: chain } = await connect('chain-app', PARTNER_OPERATION_NAMES, id);
    const asPerson = { user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as never;
    const account = (code: string, name: string, type: string) => ({ action: 'chartaccount.create', input: { code, name, type } });
    const accounts = await prepare([account('1010', 'Checking', 'asset'), account('1100', 'Accounts Receivable', 'asset'),
      account('4000', 'Repair Income', 'revenue')], 'chain-accounts', chain);
    assert.equal(accounts.status, 201, accounts.text);
    const checking = (await stepsOf(db.pool, accounts.json.sandboxId))[0].preview.entityId;
    const invoice = { id: `${id}_inv`, customerId: `${id}_c`, customerName: 'Bluebird Cycling Club', number: 'INV-1001', date: '2026-03-02', dueDate: '2026-04-01', status: 'sent', currency: 'USD', amountCents: 48050,
      items: [{ description: 'Bicycle repair', quantity: 1, rateCents: 48050, amountCents: 48050 }] };
    const sale = await prepare([{ action: 'customer.create', input: { customer: { id: `${id}_c`, name: 'Bluebird Cycling Club' } } }, { action: 'invoice.create', input: { invoice } }], 'chain-sale', chain);
    assert.equal(sale.status, 201, sale.text);
    const paid = await prepare([{ action: 'payment.receive', input: { amountCents: 20000, paymentDate: '2026-03-05', cashAccountId: checking, customerId: `${id}_c`, allocations: [{ documentId: `${id}_inv`, documentType: 'invoice', amountCents: 20000 }] } }], 'chain-paid', chain);
    assert.equal(paid.status, 201, paid.text);
    assert.match(paid.text, /Receive \$200\.00 from Bluebird Cycling Club/, 'the payment says who paid, although only the id was given');
    assert.doesNotMatch(paid.text, /recorded for Bluebird Cycling Club/, 'a waiting step does not say it was already recorded');

    const scope = { workspaceId: id, sandboxId: accounts.json.sandboxId };
    let review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
    const state = (stepId: string) => review.steps.find(step => step.id === stepId)?.state;
    const accept = async (stepIds: string[]) => { review = await reviewSandbox(asPerson, scope, { kind: 'accept', stepIds, revision: review.revision }, db); assert.equal(review.outcome, 'accepted'); };
    const [customerStep, invoiceStep] = sale.json.steps.map(step => step.stepId); const payment = paid.json.steps[0].stepId;
    await accept(accounts.json.steps.map(step => step.stepId));
    assert.deepEqual([customerStep, invoiceStep, payment].map(state), ['pending', 'pending', 'pending'], 'the accounts are the ones the draft was made with');
    await accept([customerStep]);
    assert.equal(state(invoiceStep), 'pending', 'so is the customer');

    // a real change does ask, and accepting what builds on it says which step to open
    await db.collection('customers').doc(`${id}_c`).update({ notes: 'Pays by card' });
    review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
    assert.equal(state(invoiceStep), 'needs-recheck');
    await assert.rejects(reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [payment], confirmRechecked: [payment], revision: review.revision }, db),
      { code: 'SANDBOX_RECHECK_REQUIRED', message: /This needs step 5 first \(Create invoice INV-1001\)/ });
    review = await reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [invoiceStep, payment], confirmRechecked: [invoiceStep, payment], revision: review.revision }, db);
    assert.equal(review.outcome, 'accepted');
    const { rows } = await db.pool.query(`select data->>'entityName' as name from public."payments" where workspace_id = $1`, [id]);
    assert.deepEqual(rows, [{ name: 'Bluebird Cycling Club' }]);

    // recording alone, all in one go: an invoice, its income over three months, and the two payments that settle it (live test, 25 Dec)
    const grants = await db.collection('agentGrants').where('workspaceId', '==', id).get();
    await setAgentRecording(db, id, grants.docs[0].id, { uid: owner }, { mode: 'record_alone', enabled: true, askAboveCents: 1_000_000 });
    const deferred = await prepare([account('2300', 'Deferred Revenue', 'liability')], 'chain-deferred', chain);
    review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
    await accept(deferred.json.steps.filter(step => state(step.stepId) === 'pending').map(step => step.stepId));
    const { rows: [income] } = await db.pool.query(`select id from public."chartAccounts" where workspace_id = $1 and data->>'code' = '4000'`, [id]);
    const plan = { ...invoice, id: `${id}_plan`, number: 'INV-1002', amountCents: 90000,
      items: [{ description: 'Bicycle repair', quantity: 1, rateCents: 90000, amountCents: 90000 }] };
    const settle = (amountCents: number, paymentDate: string) => ({ action: 'payment.receive', input: { amountCents, paymentDate, cashAccountId: checking, customerId: `${id}_c`, allocations: [{ documentId: plan.id, documentType: 'invoice', amountCents }] } });
    const whole = await prepare([{ action: 'invoice.create', input: { invoice: plan } },
      { action: 'invoice.spread', input: { invoiceId: plan.id, revenueAccountId: income.id, amountCents: 90000, months: 3, startMonth: '2026-03' } },
      settle(30001, '2026-03-10'), settle(59999, '2026-04-10')], 'chain-whole', chain);
    assert.equal(whole.status, 201, whole.text);
    assert.deepEqual(whole.json.steps.map(step => step.status), ['accepted', 'accepted', 'accepted', 'accepted'], whole.text);
    assert.match(String(whole.json.steps[1].title), /^Spread \$900\.00 of .*INV-1002.* over 3 months from 2026-03$/);
    const { rows: [settled] } = await db.pool.query(`select data->>'status' as status from public."invoices" where id = $1`, [plan.id]);
    assert.equal(settled.status, 'paid');
  });

  test('a change to a closed month is kept as a question, and works once the month is open or the date is changed', async () => {
    const { token: closer } = await connect('closed-app', PARTNER_OPERATION_NAMES);
    const lockAt = (date: string | null) => db.collection('workspaces').doc(ws).update({ lockDate: date });
    const at = (date: string, amountCents: number, description: string) => {
      const step = entry(amountCents, description);
      return { ...step, input: { transaction: { ...step.input.transaction, date } } };
    };
    const asPerson = { user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as never;
    const before = await count('transactions');
    await lockAt('2026-01-31');
    try {
      const steps = [at('2026-01-15', 700, 'Lamp oil'), at('2026-01-16', 900, 'Rope'), at('2026-02-10', 800, 'Twine')];
      const made = await prepare(steps, 'prepare-closed', closer);
      assert.equal(made.status, 201, made.text);
      assert.deepEqual(made.json.steps.map(step => step.status), ['closed_month', 'closed_month', 'awaiting_person_review']);
      assert.match(made.text, /closed through 2026-01-31/);
      assert.equal((await prepare(steps, 'prepare-closed', closer)).json.created, false, 'sent again, it is there once');
      const scope = { workspaceId: ws, sandboxId: made.json.sandboxId };
      const [lamp, rope, twine] = made.json.steps.map(step => step.stepId);

      // written out for the owner, and nothing about it can be accepted
      let review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
      const kept = review.steps.find(step => step.id === lamp)!;
      assert.equal(kept.preview.effectiveDate, '2026-01-15');
      assert.deepEqual(kept.preview.lines, ['Lamp oil']);
      assert.deepEqual(kept.preview.accounts?.map(line => [line.accountName, line.amountCents]), [['Office Supplies', 700], ['Cash', -700]]);
      assert.equal(kept.preview.submittedApp, 'App closed-app');
      await assert.rejects(reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [lamp], revision: review.revision }, db));

      // the rest of the work is not held up: it is recorded, and the two questions stay
      review = await reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [twine], revision: review.revision }, db);
      assert.equal(review.outcome, 'accepted');
      assert.equal(await count('transactions'), before + 1);

      // another date: this one can be recorded, although the other still waits
      review = await reviewSandbox(asPerson, scope, { kind: 'edit', stepId: rope, input: withJournalFields(review.steps.find(step => step.id === rope)!.input, { date: '2026-02-01' }), revision: review.revision }, db);
      assert.equal(review.steps.find(step => step.id === rope)?.state, 'pending');
      assert.equal(review.steps.find(step => step.id === rope)?.preview.closedMonth, undefined);
      assert.equal(review.steps.find(step => step.id === lamp)?.preview.closedMonth, true);
      await assert.rejects(reviewSandbox(asPerson, scope, { kind: 'edit', stepId: lamp, input: withJournalFields(kept.input, { date: '2026-01-20' }), revision: review.revision }, db), { code: 'PERIOD_LOCKED' });

      // a person opens the month: looking again is enough, and it still asks before recording
      await lockAt(null);
      review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
      assert.equal(review.steps.find(step => step.id === lamp)?.state, 'needs-recheck');
      review = await reviewSandbox(asPerson, scope, { kind: 'accept', stepIds: [lamp, rope], confirmRechecked: [lamp, rope], revision: review.revision }, db);
      assert.equal(review.outcome, 'accepted');
      assert.equal(await count('transactions'), before + 3);
      const { rows } = await db.pool.query(`select data->'entryOrigin'->>'app' as app from public."transactions" where workspace_id = $1 and data->>'description' = 'Lamp oil'`, [ws]);
      assert.deepEqual(rows, [{ app: 'App closed-app' }]);
    } finally { await lockAt(null); }
  });

  test('a payment kept as a question shows the currency of what it pays, never a guess', async () => {
    const { token: payer } = await connect('payer-app', PARTNER_OPERATION_NAMES);
    const invoice = (id: string, workspaceId: string, currency?: string) => db.collection('invoices').doc(id).set({
      id, workspaceId, number: id, status: 'sent', date: '2026-01-05', customerId: `${workspaceId}_c`, amountCents: 1000, items: [], ...(currency ? { currency } : {}) });
    await db.collection('customers').doc(`${ws}_c`).set({ id: `${ws}_c`, workspaceId: ws, name: 'Lantern Shop', status: 'active' });
    await db.collection('customers').doc(`${otherWs}_c`).set({ id: `${otherWs}_c`, workspaceId: otherWs, name: 'Lantern Shop', status: 'active' });
    await invoice(`${ws}_yen`, ws, 'JPY');
    await invoice(`${ws}_home`, ws);
    await invoice(`${otherWs}_yen`, otherWs, 'JPY');
    const pay = (documentIds: string[]) => ({ action: 'payment.receive', input: {
      amountCents: 1000 * documentIds.length, paymentDate: '2026-01-20', cashAccountId: `${ws}_cash`, customerId: `${ws}_c`,
      allocations: documentIds.map(documentId => ({ documentId, documentType: 'invoice', amountCents: 1000 })),
    } });
    await db.collection('workspaces').doc(ws).update({ lockDate: '2026-01-31' });
    try {
      const unmatched = { ...pay([]), input: { ...pay([]).input, amountCents: 1000 } };
      const made = await prepare([pay([`${ws}_yen`]), pay([`${ws}_home`]), unmatched, pay([`${ws}_yen`, `${ws}_home`]), pay([`${otherWs}_yen`])], 'prepare-payer', payer);
      assert.equal(made.status, 201, made.text);
      const review = await reviewSandbox({ user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as never,
        { workspaceId: ws, sandboxId: made.json.sandboxId }, { kind: 'review' }, db);
      assert.deepEqual(review.steps.map(step => [step.preview.closedMonth, step.preview.lines]),
        [[true, ['¥1,000']], [true, ['$10.00']], [true, ['$10.00']], [true, []], [true, []]], 'two currencies, or an invoice of other books: no amount');
    } finally { await db.collection('workspaces').doc(ws).update({ lockDate: null }); }
  });

  test('every action it may prepare works without the id of the books, and none reaches into other books', async () => {
    const { commandRegistry } = await import('../server/commands/defaultRegistry');
    const { inOwnBooks, otherBooks, partnerMayPrepare, withoutBooksId } = await import('../server/services/agentPrepare');
    const unusable: string[] = [];
    for (const command of commandRegistry.list().filter(row => partnerMayPrepare(row.name))) {
      const example = command.describe.example as Record<string, unknown>;
      if (!command.input.safeParse(example).success) continue;
      const asked = withoutBooksId(example) as Record<string, unknown>;
      if (!command.input.safeParse(inOwnBooks(command.input, asked, ws)).success) unusable.push(command.name);
    }
    assert.deepEqual(unusable, []);
    assert.equal(otherBooks({ targetWorkspaceId: otherWs }, ws), 'targetWorkspaceId');
    assert.equal(otherBooks({ entityWorkspaceIds: [ws, otherWs] }, ws), 'entityWorkspaceIds');
    assert.equal(otherBooks({ lines: [{ workspaceId: ws }] }, ws), null);
  });

  test('an app kept to some kinds of work finds and prepares only those', async () => {
    const { token: sales } = await connect('sales-app', PARTNER_OPERATION_NAMES, ws, { work: ['sales'] });
    const names = async (words: string) => (await post('/actions/find', { words, limit: 5 }, sales)).json.actions.map(row => row.action);
    assert.ok((await names('new customer')).includes('customer.create'));
    assert.ok((await names('journal entry')).every(name => !name.startsWith('journal.')));
    const refused = await prepare([entry(100)], 'sales-0001', sales);
    assert.equal(refused.status, 403, refused.text);
    const { partnerMayPrepare } = await import('../server/services/agentPrepare');
    // a new area Flo may draft in is offered to connected apps too, or is named here as one for people and Flo only
    const { draftableCommands } = await import('../server/services/agentOperations');
    const area = (name: string) => name.split('.')[0];
    const draftable = draftableCommands({ uid: owner, members: [owner] }, { uid: owner }).map(command => command.name);
    const offered = new Set(draftable.filter(name => partnerMayPrepare(name)).map(area));
    assert.deepEqual([...new Set(draftable.map(area))].filter(name => !offered.has(name)).sort(), ['employee', 'payroll', 'period', 'query']);
    for (const unknown of ['apikey.provision', 'user.provision', 'webhook.replay', 'seller.saveplan']) assert.equal(partnerMayPrepare(unknown), false, unknown);
    const { partnerWorkSchema } = await import('../server/auth/agentGrant');
    assert.equal(partnerWorkSchema.safeParse([]).success, false, 'no kind at all is the same as not ticking it');
    assert.equal(partnerWorkSchema.safeParse(['payroll']).success, false);
  });

  test('TB-12: a limit holds on the step itself — no statement lines through a batch, and no connection deletes', async () => {
    const { token: entries } = await connect('entries-app', PARTNER_OPERATION_NAMES, ws, { work: ['entries'] });
    // a statement line carries no currency of its own: it is the books' (the input schema refuses one)
    const line = (id: string) => ({ id, date: '2026-03-11', description: 'Card settlement', amountCents: 125000, accountId: `${ws}_cash` });
    const linesBefore = await count('bankLines');
    // a batch of entries is entries work; the statement lines inside the same call are bank work
    const imported = await prepare([{ action: 'journal.bulk', input: { bankLines: [line(`${ws}_imported`)] } }], 'limits-0001', entries);
    assert.equal(imported.status, 403, imported.text);
    assert.match(imported.text, /bank statement lines/);
    assert.equal(await count('bankLines'), linesBefore, 'nothing was imported by a refused batch');
    // deleting is never a connection's: not by name, not inside a batch, not through a rule
    const byName = await prepare([{ action: 'invoice.delete', input: { id: `${ws}_inv` } }], 'limits-0002');
    assert.equal(byName.status, 403, byName.text);
    const inBatch = await prepare([{ action: 'journal.bulk', input: { entityMutation: { collection: 'invoices', docId: `${ws}_inv`, action: 'delete' } } }], 'limits-0003');
    assert.equal(inBatch.status, 403, inBatch.text);
    assert.match(inBatch.text, /delete/);
    const byRule = await prepare([{ action: 'autorule.create', input: { rule: { name: 'Bank fee', condition: { descriptionContains: 'FEE' }, action: { deleteTransaction: true } } } }], 'limits-0004');
    assert.equal(byRule.status, 403, byRule.text);
    const rules = await db.pool.query(`select count(*)::int as n from public."autoRules" where workspace_id = $1`, [ws]);
    assert.equal(rules.rows[0].n, 0, 'no rule was written');
    // a connection the owner kept for bank work still imports its statement: the limit is the kind, not the command
    const { token: bank } = await connect('bank-app', PARTNER_OPERATION_NAMES, ws, { work: ['bank'] });
    const allowed = await prepare([{ action: 'journal.bulk', input: { bankLines: [line(`${ws}_imported_ok`)] } }], 'limits-0005', bank);
    assert.equal(allowed.status, 201, allowed.text);
    // a bank connection imports its statement: the line is in the draft it prepared (nothing is recorded until the
    // person accepts it — this connection has no allowance to record alone)
    assert.match(allowed.text, /1 bank lines/, 'the statement line is the draft\u2019s work');
    assert.equal(await count('bankLines'), linesBefore, 'a draft records nothing by itself');
  });

  test('each app has one running draft of its own, beside the person\'s three, and it stays open while work arrives', async () => {
    const { openSandbox } = await import('../server/commands/sandboxReview');
    const { listOpenSandboxes } = await import('../server/db/pg/sandboxReviewStore');
    const asPerson = { user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as never;
    const own = [];
    for (let n = 0; n < 3; n++) own.push((await openSandbox(asPerson, ws, db)).id);
    await assert.rejects(openSandbox(asPerson, ws, db), { code: 'SANDBOX_LIMIT' });

    const { token: steady } = await connect('steady-app', PARTNER_OPERATION_NAMES);
    const made = await prepare([entry(4100)], 'steady-0001', steady);
    assert.equal(made.status, 201, made.text);
    assert.equal(own.includes(made.json.sandboxId), false, 'never in a draft of the person');
    const link = new URL(made.json.reviewUrl);
    assert.deepEqual([link.searchParams.get('draft'), link.searchParams.get('sandboxId'), link.searchParams.get('workspaceId'), link.hash],
      [made.json.draftId, made.json.sandboxId, ws, '#sandbox-review']);
    await db.pool.query(`update sandbox.sandboxes set expires_at = now() + interval '1 hour' where id = $1`, [made.json.sandboxId]);
    const more = await prepare([entry(4200)], 'steady-0002', steady);
    assert.equal(more.status, 201, more.text);
    assert.equal(more.json.sandboxId, made.json.sandboxId, 'one running draft');
    const open = await listOpenSandboxes(db.pool, ws, owner);
    const running = open.find(row => row.id === made.json.sandboxId)!;
    assert.equal(running.app, 'App steady-app');
    assert.ok(Date.parse(running.expiresAt) - Date.now() > 6 * 86_400_000, 'new work has its full time');
    assert.ok(own.every(id => open.find(row => row.id === id)?.app === undefined));
    await db.pool.query('delete from sandbox.sandboxes where id = any($1)', [own]);
  });

  test('OR-9: it tells support what is wrong, once, without secrets, and only when it may', async () => {
    const report = { kind: 'missing', title: 'No way to split a payment', details: 'I looked for "split payment" and found nothing. Key _lfp_abcdefghijklmnop1234_ and account 4455667788.', tool: 'ledgerflow_find_action' };
    const none = await post('/support-reports', report, readerless);
    assert.equal(none.status, 403, 'a connection from before, or without the tick, may not');
    const { id: reporterId, token: reporter } = await connect('reporter-app', ['reports.read', 'support.report']);
    const before = await count('transactions');
    // two at the same moment, and once more later: one ticket
    const both = await Promise.all([post('/support-reports', report, reporter), post('/support-reports', report, reporter)]);
    assert.deepEqual(both.map(row => row.status).sort(), [200, 201], both.map(row => row.text).join());
    const again = await post('/support-reports', { ...report, title: 'No way to  SPLIT a payment' }, reporter);
    assert.equal(again.json.created, false);
    const { rows } = await db.pool.query(`select t.data as ticket, m.data as message from public."supportTickets" t join public."supportMessages" m on m.data->>'ticketId' = t.id where t.workspace_id = $1`, [ws]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ticket.subject, 'App reporter-app: No way to split a payment');
    assert.equal(rows[0].ticket.uid, owner, 'the person who connected it sees the ticket and gets the answer');
    assert.deepEqual([rows[0].ticket.status, rows[0].ticket.unreadForAdmin, rows[0].ticket.tags], ['open', true, ['connected app', 'missing']]);
    assert.match(rows[0].message.body, /connected app "App reporter-app"/);
    assert.doesNotMatch(rows[0].message.body, /abcdefghijklmnop1234|4455667788/);
    assert.equal(await count('transactions'), before);
    assert.equal((await post('/support-reports', { kind: 'praise', title: 'Nice', details: 'x' }, reporter)).status, 400);
    for (let n = 2; n <= 10; n++) assert.equal((await post('/support-reports', { ...report, title: `Another thing, number ${n}` }, reporter)).status, 201);
    const tooMany = await post('/support-reports', { ...report, title: 'One too many today' }, reporter);
    assert.deepEqual([tooMany.status, tooMany.json.code], [429, 'SUPPORT_REPORT_LIMIT'], tooMany.text);
    // connecting the app again does not start the day's count over
    const renewed = await connect('reporter-app', ['support.report']);
    if (renewed.id === reporterId) assert.equal((await post('/support-reports', { ...report, title: 'After connecting again' }, renewed.token)).status, 429);
  });

  test('OR-7: it saves its place in a long job and a new connection goes on there', async () => {
    const { id: grantId, token: first } = await connect('closing-app', ['reports.read']);
    const from = { 'X-Forwarded-For': '10.7.7.7' };
    const save = async (body: object, use: string) => {
      const answer = await post('/runs', body, use, from);
      return { ...answer, json: answer.json as unknown as { code?: string; saved: PartnerRun; details?: { current?: PartnerRun } } };
    };
    const unfinished = async (use: string) => ((await (await fetch(`${base}/api/v1/agent/v1/capabilities`, { headers: { Authorization: `Bearer ${use}`, ...from } })).json()) as { unfinished: PartnerRun[] }).unfinished;
    assert.deepEqual(await unfinished(first), []);
    const before = await count('transactions');
    const start = { run: 'close-2026-11', title: 'Close November', steps: [{ id: 'bank', title: 'Bank lines of 4455667788' }, { id: 'bills', title: 'Bills' }, { id: 'report', title: 'Report' }] };
    assert.equal((await save({ run: 'close-2026-11', done: [{ id: 'bank' }] }, first)).status, 404, 'a job starts with a title and steps');
    // the answer is lost and it is sent again, twice at the same moment: one job
    const both = await Promise.all([save(start, first), save(start, first)]);
    assert.deepEqual(both.map(row => row.status).sort(), [200, 201], both.map(row => row.text).join());
    assert.equal(both[0].json.saved.revision, 1);
    assert.doesNotMatch(both[0].text, /4455667788/);
    const step = { run: 'close-2026-11', revision: 1, done: [{ id: 'bank', result: 'dr_1' }], position: 'cursor-2' };
    const saved = await save(step, first);
    assert.deepEqual([saved.status, saved.json.saved.revision, saved.json.saved.position], [200, 2, 'cursor-2'], saved.text);
    assert.equal((await save(step, first)).json.saved.revision, 2, 'the same save again changes nothing');
    const late = await save({ run: 'close-2026-11', revision: 1, done: [{ id: 'report' }] }, first);
    assert.deepEqual([late.status, late.json.code, late.json.details?.current?.revision], [409, 'RUN_CHANGED', 2], late.text);
    assert.equal((await save({ run: 'close-2026-11', revision: 2, done: [{ id: 'taxes' }] }, first)).status, 400);
    assert.equal((await save({ run: 'close-2026-11', revision: 2, position: 'lfp_abcdefghijklmnopqrstuvwxyz' }, first)).status, 400);
    // the app is connected again: it finds its place
    const again = await connect('closing-app', ['reports.read']);
    assert.equal(again.id, grantId);
    const [found] = await unfinished(again.token);
    assert.deepEqual([found.run, found.revision, found.position, found.steps.map(row => row.done === true), found.steps[0].result], ['close-2026-11', 2, 'cursor-2', [true, false, false], 'dr_1']);
    // another app does not see it; the owner sees how far it is
    assert.deepEqual(await unfinished((await connect('nosy-app', ['reports.read'])).token), []);
    const shown = async () => publicGrantView((await db.collection('agentGrants').doc(grantId).get()).data() as unknown as Parameters<typeof publicGrantView>[0]).runs.map(({ title, state, done, steps }) => [title, state, done, steps]);
    assert.deepEqual(await shown(), [['Close November', 'working', 1, 3]]);
    for (const run of ['second', 'third']) assert.equal((await save({ ...start, run }, again.token)).status, 201);
    assert.deepEqual([(await save({ ...start, run: 'fourth' }, again.token)).json.code], ['RUN_LIMIT']);
    const ended = await save({ run: 'close-2026-11', revision: 2, done: [{ id: 'bills' }, { id: 'report' }], position: null, state: 'finished' }, again.token);
    assert.deepEqual([ended.status, ended.json.saved.position], [200, undefined], ended.text);
    assert.deepEqual((await unfinished(again.token)).map(row => row.run), ['second', 'third']);
    assert.deepEqual((await shown()).at(-1), ['Close November', 'finished', 3, 3]);
    assert.equal(await count('transactions'), before);
  });

  test('OR-6, OR-10: the first answer says what is left today and how these books are cut', async () => {
    const ask = async (use: string) => (await (await fetch(`${base}/api/v1/agent/v1/capabilities`, { headers: { Authorization: `Bearer ${use}` } })).json()) as Answer;
    const node = (id: string, dimensionId: string, description: string, more: object = {}) => db.collection('dimensionNodes').doc(`${ws}_${dimensionId}_${id}`).set({ id, dimensionId, description, workspaceId: ws, ...more });
    await node('W1', 'world', 'North Studio LLC', { defaultCurrency: 'CAD' });
    await node('W2', 'world', 'South Studio LLC');
    await node('L1', 'location', 'Harbor desk 4455667788');
    await node('L2', 'location', 'Closed desk', { status: 'archived' });
    const { token: fresh } = await connect('shape-app', ['books.read', 'reports.read', 'support.report']);
    const first = await ask(fresh);
    const second = await ask(fresh);
    assert.equal(second.left.requests, first.left.requests - 1, 'the question itself counts');
    assert.deepEqual([first.left.supportReports, first.left.recordAlone, first.left.recordThroughApp], [10, null, null]);
    assert.ok(Date.parse(first.left.startsAgainAt) > Date.now());
    const labels = Object.fromEntries(first.books.labels.map(label => [label.id, label]));
    assert.deepEqual(labels.world, { id: 'world', name: 'Company', isCompany: true, values: [{ id: 'W1', name: 'North Studio LLC', currency: 'CAD' }, { id: 'W2', name: 'South Studio LLC' }] });
    assert.deepEqual(labels.location.values, [{ id: 'L1', name: 'Harbor desk …7788' }], 'long numbers are cut, closed values are left out');
    assert.deepEqual(first.books.currencies, ['USD', 'CAD']);
    assert.equal(first.books.postedEntriesIn, 'transactions');
    assert.ok(first.books.reportsByLabel.includes('profit-and-loss') && !first.books.reportsByLabel.includes('inventory-valuation'));
    // OR-12: the link it is told to offer opens as a page of these books
    const offer = first.books.ownPage.link.replace('NAME', 'Harbor%20desk').replace('REPORT~PERIOD~COMPARE~LABELS', `${first.books.ownPage.comparable[0]}~${first.books.ownPage.periods[0]}~lastYear~location%3DL1`);
    assert.deepEqual(ownPageFromLink(new URL(offer, 'https://x.test').search), { books: ws, page: { name: 'Harbor desk', parts: [{ report: 'profit-and-loss', period: 'this-month', compare: 'lastYear', labels: 'location=L1' }] } });
    // the ids it is given are the ids the report takes
    const cut = await post('/books/report', { report: 'profit-and-loss', params: { startDate: '2026-01-01', endDate: '2026-12-31', labels: 'world=W1' } }, fresh);
    assert.equal(cut.status, 200, cut.text);
    assert.equal('books' in await ask(readerless), false, 'an app that may not read the books is not told their labels');
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: 'W1' });
    try {
      const only = await ask(fresh);
      assert.equal(only.books.onlyCompany, 'W1');
      assert.doesNotMatch(JSON.stringify(only.books), /South Studio|Harbor desk/);
    } finally { await db.collection('workspaces').doc(ws).update({ assistantWorldScope: null }); }
  });

  test('OR-5, OR-8: a lost answer is found by its key, and says in one word what the person decided', async () => {
    const byKey = async (key: string, use = token) => {
      const answer = await fetch(`${base}/api/v1/agent/v1/status/by-key`, { headers: { Authorization: `Bearer ${use}`, 'Idempotency-Key': key } });
      return { status: answer.status, json: await answer.json() as Answer };
    };
    const { token: own } = await connect('lost-app', ['books.read', 'drafts.prepare', 'status.read']);
    assert.equal((await byKey('lost-answer-1', own)).status, 404);
    const made = await prepare([entry(1100, 'Lost one'), entry(1200, 'Lost two')], 'lost-answer-1', own);
    assert.equal(made.status, 201, made.text);
    const found = await byKey('lost-answer-1', own);
    assert.deepEqual([found.status, found.json.id, found.json.decision], [200, made.json.draftId, 'waiting']);
    assert.equal((await byKey('lost-answer-1')).status, 404, 'another connection does not find it');
    const person = { user: { uid: owner, email: `owner_${tag}@outsidebooks.test`, admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
    const place = { workspaceId: ws, sandboxId: made.json.sandboxId };
    const [one, two] = made.json.steps.map(step => step.stepId);
    let review = await reviewSandbox(person, place, { kind: 'review' }, db);
    const input = (review.steps.find(step => step.id === one) as { input: { transaction: object } }).input;
    review = await reviewSandbox(person, place, { kind: 'edit', stepId: one, input: { ...input, transaction: { ...input.transaction, description: 'Said better' } }, revision: review.revision }, db);
    review = await reviewSandbox(person, place, { kind: 'accept', stepIds: [one], confirmRechecked: [one], revision: review.revision }, db);
    await reviewSandbox(person, place, { kind: 'reject', stepIds: [two], revision: review.revision }, db);
    const decided = (await byKey('lost-answer-1', own)).json;
    assert.deepEqual([decided.decision, decided.steps[0].changedByPerson, decided.steps[1].status], ['partly_accepted', true, 'rejected']);
    assert.match(decided.next, /ask the person/);
  });

  test('books that require two steps: an app works there when the owner connected it with two steps, and nothing opens for one without', async () => {
    const actor = { uid: owner, email: `owner_${tag}@outsidebooks.test`, aal: 'aal2' };
    const made = await consentAgentGrant(db, ws, actor, { clientId: 'two-steps', clientName: 'Two steps', purpose: 'Keeping the books', operations: [...PARTNER_OPERATION_NAMES] } as unknown as Parameters<typeof consentAgentGrant>[3]);
    const strong = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    const key = (await createConnectionKey(db, ws, actor, { name: 'Two steps key', operations: ['books.read'] })).key;
    const weakKey = (await createConnectionKey(db, ws, { ...actor, aal: 'aal1' }, { name: 'One step key', operations: ['books.read'] })).key;
    await db.collection('workspaces').doc(ws).update({ requireTwoStep: true });
    try {
      for (const [name, credential, expected] of [['app', strong, 200], ['key', key, 200], ['one step', token, 403], ['one-step key', weakKey, 403]] as const) {
        const read = await post('/books/list', { collection: 'vendors' }, credential);
        assert.equal(read.status, expected, `${name}: ${read.text}`);
      }
      const draft = await prepare([entry(5)], 'prepare-strong', strong);
      assert.equal(draft.status, 201, draft.text);
      assert.equal(draft.json.steps[0].status, 'awaiting_person_review', 'a person still decides');
      const refused = await prepare([entry(5)], 'prepare-weak');
      assert.deepEqual([refused.status, refused.json.code], [403, 'TWO_STEP_REQUIRED']);
      const person = { user: { uid: owner, email: actor.email, admin: false, aal: 'aal1' }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
      await assert.rejects(reviewSandbox(person, { workspaceId: ws, sandboxId: draft.json.sandboxId }, { kind: 'review' }, db), { code: 'TWO_STEP_REQUIRED' });
    } finally { await db.collection('workspaces').doc(ws).update({ requireTwoStep: false }); }
  });

  test('a recurring invoice says its fields, and one that would never run is refused', async () => {
    const found = await post('/actions/find', { words: 'recurring invoice every month' });
    const save = found.json.actions.find(row => row.action === 'record.save')!;
    assert.ok(save, found.text);
    const data = save.inputSchema.properties.data as { description: string; properties: Record<string, { enum?: string[] }> };
    assert.deepEqual(data.properties.frequency.enum, ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']);
    assert.match(data.description, /A new one needs .*isActive.*nextOccurrence/);
    const rule = {
      description: 'Care plan', amountCents: 12000, frequency: 'monthly', nextOccurrence: '2026-04-01', isActive: true, type: 'invoice',
      invoiceTemplate: { customerId: `${ws}_c`, customerName: 'Alder Studio', amountCents: 12000, dueDays: 14, items: [{ description: 'Care plan', quantity: 1, rateCents: 12000, amountCents: 12000 }] },
    };
    const step = (more: object) => [{ action: 'record.save', input: { collection: 'recurring', data: { ...rule, ...more } } }];
    const typo = await prepare(step({ frequency: 'montly' }), `recur-typo-${tag}`);
    assert.equal(typo.status, 400, typo.text);
    assert.match(typo.text, /frequency/);
    assert.match((await prepare(step({ startsOn: '2026-04-01' }), `recur-unknown-${tag}`)).text, /startsOn: not a field to send/);
    const right = await prepare(step({}), `recur-right-${tag}`);
    assert.ok(right.status < 300, right.text);
    assert.equal(right.json.steps[0].status, 'awaiting_person_review');
  });

  test('what only a person does is said, with its page', async () => {
    const answer = await post('/actions/find', { words: 'send invoice reminder' });
    const said = answer.json as unknown as { doneByAPerson: { page: string } };
    assert.equal(said.doneByAPerson.page, `${base}/#sales`);
  });

  test('losing the role or the connection stops reading and preparing at once', async () => {
    await db.collection('workspaces').doc(ws).update({ requireTwoStep: true });
    assert.equal((await prepare([entry(5)], 'prepare-2step')).status, 403);
    await db.collection('workspaces').doc(ws).update({ requireTwoStep: false });
    assert.equal((await post('/books/list', { collection: 'vendors' })).status, 200);
    // a connection of its own: the one this file has prepared with all along has spent its daily proposals, and a
    // budget refusal would hide the revocation this test is about
    const own = await connect('revoked-app', PARTNER_OPERATION_NAMES);
    assert.equal((await prepare([entry(7)], 'prepare-own', own.token)).status, 201);
    await db.collection('agentGrants').doc(own.id).update({ status: 'revoked', revokedAt: new Date().toISOString() });
    const books = await post('/books/list', { collection: 'vendors' }, own.token);
    assert.equal(books.status, 401, books.text);
    const refused = await prepare([entry(6)], 'prepare-revoked', own.token);
    assert.equal(refused.status, 401, refused.text);
    // and the connection that prepared before still answers the same way once it is revoked too
    await db.collection('agentGrants').doc(grantId).update({ status: 'revoked', revokedAt: new Date().toISOString() });
    assert.equal((await post('/books/list', { collection: 'vendors' })).status, 401);
  });
});
