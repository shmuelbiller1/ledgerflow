/**
 * A connected app on the real database and the real routes: it can try its steps without leaving a draft, read hours,
 * automatic rules and stages (never rates or people), and the reports that only screens had.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { PARTNER_OPERATION_NAMES, type PartnerBooksShape, type PartnerLeft } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
interface Step { title?: string; stepId: string; action: string; status: string; changedByPerson?: true }
interface Answer {
  code?: string; kind?: string; id?: string; decision?: string; next: string; left: PartnerLeft; books: PartnerBooksShape; draftId: string; sandboxId: string; reviewUrl: string; created: boolean; recorded: boolean; steps: Step[];
  details: { step?: number; field?: string }; result: { booksCurrency?: string };
  actions: Array<{ action: string; description: string; inputSchema: { properties: Record<string, unknown> } }>;
}

describe('Trying out, hours and more reports for a connected app', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_tr_${tag}`; const otherWs = `ws_ty_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let token = ''; let grantId = '';
  let savedEnv: Record<string, string | undefined> = {};

  const post = async (path: string, body: unknown, use = token, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${use}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers }, body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as Answer };
  };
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
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('outsidebooks');
    process.env.SESSION_SECRET = 'test-outside-books-session-secret-00000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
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
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[ws, otherWs]]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'journalEntries', 'vendors', 'customers', 'invoices', 'payments', 'paymentAllocations', 'numberingSeries', 'bankLines', 'documents', 'autoRules', 'assets', 'projects', 'payments', 'invoices', 'notifications', 'supportMessages', 'supportTickets', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, otherWs]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('a try-out shows each step as it would be, one after the other, and keeps nothing', async () => {
    const kept = async () => (await db.pool.query(`select (select count(*) from sandbox.sandboxes where workspace_id = $1) as sandboxes,
      (select count(*) from sandbox."sandboxSteps" s join sandbox.sandboxes b on b.id = s.sandbox_id where b.workspace_id = $1) as steps`, [ws])).rows[0] as { sandboxes: string; steps: string };
    const proposals = async () => (await db.collection('agentGrants').doc(grantId).get()).data()!.usage?.proposals ?? 0;
    const before = [await kept(), await proposals(), await count('notifications'), await count('transactions')];
    const tried = await post('/drafts', { steps: [entry(1200), entry(3400, 'Toner')], tryOut: true });
    assert.equal(tried.status, 200, tried.text);
    const { triedOut, steps } = tried.json as unknown as { triedOut: boolean; steps: Array<Record<string, unknown>> };
    assert.deepEqual([triedOut, steps.map(step => step.action)], [true, ['journal.create', 'journal.create']]);
    assert.match(JSON.stringify(steps[1]), /Toner/);
    assert.match(JSON.stringify(steps[0]), /Office Supplies.*\$12\.00/, 'a try-out shows the posting lines it would make');
    assert.match(JSON.stringify(steps[0]), /Cash.*-\$12\.00/, 'both sides of the entry are shown');
    assert.doesNotMatch(tried.text, /draftId|reviewUrl|stepId/);
    const wrong = await post('/drafts', { steps: [entry(1200), { ...entry(5), input: { transaction: { date: '2026-03-20', description: 'x', lines: [{ accountId: `${ws}_exp`, amountCents: 5 }, { accountId: `${ws}_cash`, amountCents: -4 }] } } }], tryOut: true });
    assert.ok(wrong.status >= 400, 'refused as the real call is');
    assert.deepEqual([await kept(), await proposals(), await count('notifications'), await count('transactions')], before);
    // the same steps, sent for real, and then tried again beside the draft that waits
    const sent = await prepare([entry(1200), entry(3400, 'Toner')], `try-then-${tag}`);
    assert.equal(sent.status, 201, sent.text);
    const real = (sent.json as unknown as { steps: Array<Record<string, unknown>> }).steps.map(({ stepId: _id, status: _status, ...step }) => step);
    assert.deepEqual(real, steps);
    const waiting = await kept();
    assert.equal((await post('/drafts', { steps: [entry(700)], tryOut: true })).status, 200);
    assert.deepEqual(await kept(), waiting);
  });

  test('an app says which goods came; the person reads them before the order changes', async () => {
    const order = `${ws}_po`;
    await db.collection('purchaseOrders').doc(order).set({ id: order, workspaceId: ws, uid: owner, poNumber: 'PO-7', vendorId: `${ws}_v`, vendorName: 'Harbor Print Shop', status: 'approved', currency: 'USD', totalAmountCents: 4000, receipts: [],
      items: [{ id: 'frame', description: 'Picture frame', quantity: 4, unitPriceCents: 1000, totalCents: 4000, receivedQuantity: 0 }] });
    const received = { action: 'purchaseorder.receive', input: { id: order, receivedDate: '2026-03-20', lines: [{ poItemId: 'frame', quantity: 3 }] } };
    assert.equal((await post('/drafts', { steps: [received], tryOut: true })).status, 200);
    const drafted = await prepare([received], 'goods-came-0001');
    assert.equal(drafted.status, 201, drafted.text);
    assert.match(drafted.text, /3 × Picture frame/);
    assert.deepEqual((await db.collection('purchaseOrders').doc(order).get()).data()?.receipts, []);
    const salesOnly = await connect('sales_only', ['drafts.prepare'], ws, { work: ['sales'] });
    assert.equal((await prepare([received], 'goods-came-0002', salesOnly.token)).json.code, 'OPERATION_NOT_GRANTED');
  });

  test('hours, their own rate, rules and stages can be read; people, workspace rates and other papers cannot', async () => {
    const paper = (id: string, data: object) => db.collection('documents').doc(`${ws}_${id}`).set({ workspaceId: ws, ...data });
    await paper('file', { name: 'Lease.pdf', fileUrl: 'https://files.test/x' });
    await paper('timeRates', { kind: 'timeRates', rates: { people: { [owner]: 777100 } } });
    await paper('hours', { kind: 'timeEntry', person: owner, date: '2026-03-02', minutes: 90, description: 'Fitting', billable: true, rateCents: 777200, status: 'approved', paidRunId: 'run-secret' });
    await paper('other', { kind: 'timeEntry', person: 'someone-else', date: '2026-03-03', minutes: 30, description: 'Painting', billable: false, status: 'open' });
    await paper('watch', { kind: 'watch', watcher: 'someone-else', record: { type: 'invoice', id: 'watched-secret' } });
    await paper('stage', { kind: 'recordStage', record: { type: 'bill', id: 'b1' }, stage: 'Checked' });
    await db.collection('autoRules').doc(`${ws}_rule`).set({ workspaceId: ws, name: 'Paper', isActive: true, condition: { descriptionContains: 'PAY 4455667788' }, action: { targetAccountId: `${ws}_exp` }, inner: 'rule-secret' });
    const files = await post('/books/list', { collection: 'documents', count: true });
    assert.equal(files.status, 200, files.text);
    const list = (answer: { json: unknown }) => (answer.json as { result: { records: Array<Record<string, unknown>>; total?: number } }).result;
    assert.deepEqual([list(files).records.map(row => row.id).sort(), list(files).total], [[`${ws}_file`, `${ws}_stage`], 2]);
    const hours = await post('/books/list', { collection: 'timeEntries', orderBy: { field: 'date' } });
    assert.deepEqual(list(hours).records.map(row => [row.description, row.minutes, row.status, row.rateCents]), [['Fitting', 90, 'approved', 777200], ['Painting', 30, 'open', undefined]]);
    const rules = await post('/books/list', { collection: 'autoRules' });
    assert.deepEqual(list(rules).records.map(row => row.condition), [{ descriptionContains: 'PAY …7788' }]);
    assert.deepEqual(list(await post('/books/list', { collection: 'recordStages' })).records.map(row => row.stage), ['Checked']);
    const found = await post('/books/search', { text: 'Painting', collections: ['documents', 'timeEntries'] });
    assert.deepEqual((found.json as unknown as { result: { matches: Array<{ collection: string }> } }).result.matches.map(row => row.collection), ['timeEntries']);
    // the whole amounts: four digits alone can stand in a random id too
    for (const answer of [files, hours, rules, found]) assert.doesNotMatch(answer.text, /\b777100\b|7,?77\.00|777\.00|run-secret|someone-else|watched-secret|rule-secret|4455667788/);
    for (const [collection, id] of [['documents', 'timeRates'], ['documents', 'hours'], ['documents', 'watch'], ['timeEntries', 'timeRates'], ['timeEntries', 'file'], ['recordStages', 'hours']]) {
      assert.equal((await post('/books/get', { collection, id: `${ws}_${id}` })).status, 404, `${collection}/${id}`);
    }
    assert.equal((await post('/books/get', { collection: 'timeEntries', id: `${ws}_hours` })).status, 200);
    const rated = await post('/books/list', { collection: 'timeEntries', where: [{ field: 'rateCents', op: '>=', value: 1 }] });
    assert.equal(rated.status, 200);
    assert.ok(list(rated).records.some(row => row.rateCents === 777200), 'the entry rate is readable and filterable');
    for (const field of ['person', 'paidRunId']) assert.ok((await post('/books/list', { collection: 'timeEntries', where: [{ field, op: '>=', value: 1 }] })).status >= 400, field);
    const { recordCounts } = ((await (await fetch(`${base}/api/v1/agent/v1/capabilities`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { books: { recordCounts: Record<string, number> } }).books;
    assert.deepEqual([recordCounts.documents, recordCounts.timeEntries, recordCounts.autoRules], [2, 2, 1]);
    // the same person as a bookkeeper: other people's hours are gone, as on the Time page
    const { listRecords } = await import('../server/services/sandboxTools');
    const own = await listRecords(db, ws, { collection: 'timeEntries' }, 'partner', undefined, { uid: owner, role: 'bookkeeper' });
    assert.deepEqual(own.records.map(row => row.description), ['Fitting']);
  });

  test('price lists, customer groups, payment types and split rules can be read, and nothing else of the settings', async () => {
    await db.collection('workspaces').doc(ws).update({
      priceLists: [{ id: 'pl_trade1', name: 'Trade 4455667788', prices: { frame: 900, print: 450 }, customerIds: ['c1'], inner: 'list-secret' }, { id: 'pl_spring', name: 'Spring', discountPercent: 10, everyone: true, code: 'SPRING-10' }],
      customerGroups: [{ id: 'schools', name: 'Schools', paymentTerms: 'net_30' }],
      allocationRules: [{ id: 'ar_shared1', name: 'Shared bill', match: 'Harbor 4455667788', shares: [{ percent: 60, labels: { department: 'SHOP' } }, { percent: 40 }] }],
      salesReps: [{ id: 'rep', name: 'Sam', commissionPercent: 7 }],
    });
    const list = async (collection: string, more: object = {}) => {
      const answer = await post('/books/list', { collection, ...more });
      assert.doesNotMatch(answer.text, /list-secret|4455667788/);
      return { status: answer.status, ...(answer.json as unknown as { result: { total: number; records: unknown[]; booksCurrency: string } }).result };
    };
    const prices = await list('priceLists');
    assert.deepEqual([prices.total, prices.records], [2, [
      { id: 'pl_trade1', name: 'Trade …7788', currency: prices.booksCurrency, priceCount: 2, customerCount: 1 },
      { id: 'pl_spring', name: 'Spring', discountPercent: 10, everyone: true, code: 'SPRING-10' },
    ]]);
    const opened = await post('/books/get', { collection: 'priceLists', id: 'pl_trade1' });
    assert.deepEqual((opened.json as unknown as { result: { record: { prices: object } } }).result.record.prices, { frame: 900, print: 450 });
    assert.deepEqual((await list('customerGroups')).records, [{ id: 'schools', name: 'Schools', paymentTerms: 'net_30' }]);
    assert.deepEqual((await list('allocationRules')).records, [{ id: 'ar_shared1', name: 'Shared bill', match: 'Harbor …7788', shares: [{ percent: 60, labels: { department: 'SHOP' } }, { percent: 40 }] }]);
    assert.deepEqual((await list('paymentTypes')).records, []);
    assert.equal((await post('/books/get', { collection: 'priceLists', id: 'pl_none' })).status, 404);
    for (const body of [{ collection: 'salesReps' }, { collection: 'priceLists', where: [{ field: 'name', op: '==', value: 'x' }] }]) assert.equal((await post('/books/list', body)).status, 400);
    assert.equal((await post('/books/list', { collection: 'priceLists' }, (await connect('no_reading', ['drafts.prepare'])).token)).status, 403);
    // an owner who keeps assistants to one company: these lists are for all of them
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: 'NORTH' });
    assert.equal((await post('/books/list', { collection: 'priceLists' })).status, 403);
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: null });
  });

  test('a member signed in to the database directly reads files and tasks, never rates, hours or what others follow', async () => {
    const { default: pg } = await import('pg');
    const { asPgBrowser } = await import('./helpers/pgWriteBoundary');
    const client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    try {
      const seen = await asPgBrowser(client, owner, async () => (await client.query('select id from public.documents where workspace_id = $1 order by id', [ws])).rows.map(row => row.id as string));
      assert.deepEqual(seen, [`${ws}_file`, `${ws}_stage`]);
    } finally { await client.end(); }
  });

  test('profit by project, depreciation, 1099 vendors and a statement hold the figures of their screens', async () => {
    type Report = { rows: Array<{ id: string; cells: Record<string, unknown> }>; metadata: Record<string, unknown>; openingBalanceCents?: number; endingBalanceCents?: number };
    const read = async (report: string, params: object) => {
      const answer = await post('/books/report', { report, params });
      assert.equal(answer.status, 200, answer.text);
      return { ...(answer.json as unknown as { result: Report }).result, text: answer.text };
    };
    await db.collection('projects').doc(`${ws}_p`).set({ id: `${ws}_p`, workspaceId: ws, name: 'Library shelves', status: 'active', budgetCents: 30000 });
    await db.collection('chartAccounts').doc(`${ws}_inc`).set({ id: `${ws}_inc`, workspaceId: ws, code: '4000', name: 'Sales', type: 'income', category: 'Income' });
    const project = { project: 'Library shelves' };
    await db.collection('transactions').doc(`${ws}_job`).set({ id: `${ws}_job`, workspaceId: ws, date: '2025-04-10', status: 'completed', description: 'Job', lines: [
      { accountId: `${ws}_cash`, amountCents: 60000 }, { accountId: `${ws}_inc`, amountCents: -80000, dimensions: project }, { accountId: `${ws}_exp`, amountCents: 20000, dimensions: project },
    ] });
    const jobs = await read('profitability', { startDate: '2025-01-01', endDate: '2025-12-31' });
    assert.deepEqual(jobs.rows.find(row => row.cells.name === 'Library shelves')?.cells,
      { name: 'Library shelves', revenueCents: 80000, costCents: 20000, marginCents: 60000, marginBps: 7500, budgetCents: 30000, budgetLeftCents: 10000, costIs: 'posted' });
    assert.equal((await post('/books/report', { report: 'profitability', params: { by: 'mood' } })).status, 400);

    await db.collection('assets').doc(`${ws}_van`).set({ id: `${ws}_van`, workspaceId: ws, name: 'Van', status: 'active', purchasePriceCents: 120000, salvageValueCents: 0, usefulLifeYears: 5, purchaseDate: '2025-01-01', depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0 });
    const assets = await read('depreciation-ledger', { startDate: '2025-01-01', endDate: '2025-12-31' });
    assert.deepEqual(assets.rows.map(row => [row.cells.asset, row.cells.costCents, row.cells.periodCents, row.cells.bookValueCents]), [['Van', 120000, 0, 120000]]);
    const register = await post('/books/list', { collection: 'fixedAssets', count: true });
    assert.match(register.text, /"purchasePriceCents":120000/);
    assert.match(register.text, /"total":1\b/);

    const paid = (id: string, more: object) => db.collection('payments').doc(`${ws}_${id}`).set({ id: `${ws}_${id}`, workspaceId: ws, contactId: `${ws}_v`, contactName: 'Harbor Print Shop', direction: 'made', status: 'posted', currency: 'USD', ...more });
    await paid('pay1', { date: '2025-05-05', amountCents: 90000 });
    await paid('pay2', { date: '2025-06-05', amountCents: 5000, currency: 'EUR', exchangeRate: 1.1 });
    await paid('pay3', { date: '2024-06-05', amountCents: 7000 });
    const forms = await read('vendor-1099-readiness', { asOfDate: '2025-03-01' });
    assert.deepEqual([forms.metadata.taxYear, forms.metadata.limitCents, forms.metadata.paymentsInOtherCurrencies], [2025, 60000, 1]);
    assert.deepEqual(forms.rows.map(row => row.cells), [{ vendor: 'Harbor Print Shop', paidCents: 90000, overLimit: 'yes', hasTaxNumber: 'recorded', address: 'missing', marked: 'not marked' }]);

    await paid('tax1', { date: '2025-07-01', amountCents: 40000, withheldCents: 8000, withholdingRatePercent: 20, withholdingCertificate: 'C-1' });
    await paid('tax2', { date: '2025-08-01', amountCents: 10000, withheldCents: 0, withholdingRatePercent: 0 });
    await paid('tax3', { date: '2025-08-02', amountCents: 9000, withheldCents: 900, currency: 'EUR', exchangeRate: 1.1 });
    await paid('tax4', { date: '2025-08-03', amountCents: 9000, withheldCents: 900, status: 'draft' });
    await paid('tax5', { date: '2025-08-04', amountCents: 9000, withheldCents: 900, status: 'void' });
    const held = await read('vendor-withholding', { startDate: '2025-01-01', endDate: '2025-12-31' });
    assert.deepEqual(held.rows.map(row => row.cells), [{ vendor: 'Harbor Print Shop', payments: 2, paidCents: 50000, withheldCents: 8000, rateBps: 1600, certificates: 'C-1', withoutCertificate: 1, hasTaxNumber: 'recorded' }]);
    assert.deepEqual([held.metadata.paymentsInOtherCurrencies, held.metadata.draftPayments], [1, 1]);
    assert.doesNotMatch(held.text, /12-3456789|4455667788/);
    for (const id of ['tax1', 'tax2', 'tax3', 'tax4', 'tax5']) await db.collection('payments').doc(`${ws}_${id}`).delete();

    const statement = await read('contact-statement', { type: 'vendor', contactId: `${ws}_v`, startDate: '2025-01-01', endDate: '2025-12-31' });
    assert.deepEqual([statement.openingBalanceCents, statement.rows.map(row => [row.cells.type, row.cells.amountCents, row.cells.runningBalanceCents]), statement.endingBalanceCents],
      [-7000, [['Payment', -90000, -97000], ['Payment', -5500, -102500]], -102500]);
    assert.doesNotMatch(statement.text, /12-3456789|4455667788/);
    assert.equal((await post('/books/report', { report: 'contact-statement', params: { type: 'vendor', contactId: `${otherWs}_v` } })).status, 404, 'a vendor of other books is not there');
    assert.equal((await post('/books/report', { report: 'contact-statement' })).status, 400);

    // one entity's statement says what it leaves out, and what the whole account owes: less than the entity's own balance here
    await db.collection('workspaces').doc(ws).set({ dimensions: [{ id: 'world', name: 'Branch', role: 'entity' }] }, { merge: true });
    const billOf = (id: string, branch: string, amountCents: number) => db.collection('bills').doc(`${ws}_${id}`).set({ id: `${ws}_${id}`, workspaceId: ws, number: id, vendorId: `${ws}_v`, vendorName: 'Harbor Print Shop', status: 'approved', date: '2025-03-01', dueDate: '2025-04-01', amountCents, currency: 'USD', dimensions: { world: branch }, items: [{ description: 'Print', quantity: 1, unitPriceCents: amountCents, amountCents, dimensions: { world: branch } }] });
    await billOf('north', 'North', 200000);
    await billOf('south', 'South', 1000);
    const north = await read('contact-statement', { type: 'vendor', contactId: `${ws}_v`, startDate: '2025-01-01', endDate: '2025-12-31', entity: 'North' }) as Report & { entity?: Record<string, unknown> };
    assert.equal(north.endingBalanceCents, 200000);
    assert.deepEqual([north.entity?.label, north.entity?.accountBalanceCents, north.entity?.paymentsWithoutScope], ['North', 98500, 2]);
  });

  test('an open month-end step says where to deal with it', async () => {
    const answer = await post('/books/report', { report: 'month-end-checklist', params: { asOfDate: '2026-03-31' } });
    const { result } = answer.json as unknown as { result: { closePage: string; rows: Array<{ id: string; link?: string }> } };
    assert.equal(result.closePage, `${base}/#month-end-close`);
    assert.equal(result.rows.find(row => row.id.startsWith('reconcile:bankLines:'))?.link, `${base}/#reconciliation/bankLine/${encodeURIComponent(`${ws}_line`)}`);
  });
});
