/**
 * #1470: an outside assistant must see at first contact that every line has coordinates, and everything it is told must work.
 * On the real database and the real routes: the labels it is shown, each report and each example it is given, a new value it
 * suggests, and what a connection without the right to read is not told.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { periodDays } from '../server/services/agentBooks';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { PARTNER_OPERATION_NAMES, type PartnerCapabilities } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
interface Column { value: string; name?: string; expenseCents: number }
interface Answer {
  code?: string; message?: string; draftId: string; sandboxId: string; steps: Array<{ status: string }>;
  result: { columns: Column[]; total: { expenseCents: number }; totals: { amountCents: number }; name?: string; totalAssetsCents: number; booksCurrency: string };
}

describe('Outside assistant: the books as coordinates (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_ol_${tag}`, plain = `ws_op_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db; let server: Server | undefined; let base = ''; let token = ''; let totalsOnly = ''; let salesOnly = ''; let prepareOnly = ''; let plainToken = '';
  let savedEnv: Record<string, string | undefined> = {};
  const headers = (use: string) => ({ Authorization: `Bearer ${use}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' });
  const post = async (path: string, body: unknown, use = token, key?: string) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, { method: 'POST', headers: { ...headers(use), ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as Answer };
  };
  const get = async (path: string, use = token) => { const response = await fetch(`${base}/api/v1/agent/v1${path}`, { headers: headers(use) }); return { status: response.status, json: await response.json() as unknown }; };
  const capabilities = async (use = token) => (await (await fetch(`${base}/api/v1/agent/v1/capabilities`, { headers: headers(use) })).json()) as PartnerCapabilities;
  const report = (name: string, params: Record<string, string>) => post('/books/report', { report: name, params });
  const connect = async (clientId: string, operations: readonly string[], workspaceId = ws, more: object = {}) => {
    const made = await consentAgentGrant(db, workspaceId, { uid: owner, email: `owner_${tag}@outsidelabels.test` }, { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations, ...more } as unknown as Parameters<typeof consentAgentGrant>[3]);
    return (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
  };
  const person = { user: { uid: owner, email: `owner_${tag}@outsidelabels.test`, admin: false }, headers: {} } as unknown as Parameters<typeof reviewSandbox>[0];
  const accept = async (sandboxId: string) => {
    const review = await reviewSandbox(person, { workspaceId: ws, sandboxId }, { kind: 'review' }, db);
    return reviewSandbox(person, { workspaceId: ws, sandboxId }, { kind: 'accept', stepIds: review.steps.filter(step => step.state !== 'accepted').map(step => step.id), revision: review.revision } as unknown as Parameters<typeof reviewSandbox>[2], db);
  };
  const cost = (lines: object, more: object = {}, bank: object = {}) => ({
    action: 'journal.create', input: { transaction: { date: '2026-03-20', description: 'Timber', lines: [{ accountId: `${ws}_exp`, amountCents: 10001, ...lines }, { accountId: `${ws}_cash`, amountCents: -10001, ...bank }], ...more } },
  });

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('outsidelabels');
    process.env.SESSION_SECRET = 'test-outside-labels-session-secret-0000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@outsidelabels.test`);
    for (const id of [ws, plain]) {
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner' });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Materials 123456789012', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
      await makeAccount(db, `${id}_ap`, id, '2000', 'Accounts Payable', 'liability', 'Accounts Payable');
    }
    await db.collection('vendors').doc(`${ws}_v`).set({ id: `${ws}_v`, uid: owner, workspaceId: ws, name: 'Harbor Print Shop', status: 'active' });
    await db.collection('workspaces').doc(ws).update({ dimensions: [
      { id: 'category', name: 'Category' }, { id: 'world', name: 'World / Entity', isWorld: true },
      { id: 'project', name: 'Project', requiredOn: { accountIds: [`${ws}_exp`], since: '2027-01-01', refuse: true } },
      { id: 'region', name: 'Region', role: 'attributed', onlyWhereUsed: true },
      { id: 'crew', name: 'Crew', enforceOnPost: true, onlyWhereUsed: true },
    ] });
    const values = [['project', 'ROOF', 'Roof repair'], ['project', 'YARD', 'Yard 4111 1111 1111 1111'], ['project', 'OLD', 'Old', 'archived'], ['crew', 'GONE', 'Gone', 'archived'], ['region', 'NORTH', 'North'], ['region', 'COAST', 'Coast', 'active', 'NORTH']];
    for (const [dimensionId, id, description, status = 'active', parentId] of values) {
      await db.collection('dimensionNodes').doc(`${ws}_${dimensionId}_${id}`).set({ id, dimensionId, description, status, workspaceId: ws, ...(parentId ? { parentId } : {}) });
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
    token = await connect('labels-app', PARTNER_OPERATION_NAMES);
    totalsOnly = await connect('totals-app', ['reports.read']);
    salesOnly = await connect('sales-app', ['drafts.prepare'], ws, { work: ['sales'] });
    prepareOnly = await connect('prepare-app', ['drafts.prepare']);
    plainToken = await connect('plain-app', PARTNER_OPERATION_NAMES, plain);
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[ws, plain]]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'journalEntries', 'bills', 'vendors', 'dimensionNodes', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, plain]]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('the first answer says how the books work, and which labels a line must carry', async () => {
    const answer = await capabilities();
    assert.equal(Object.keys(answer)[1], 'model', 'before the long lists, right after the status');
    assert.match(answer.model!.idea, /not a list of transactions/);
    const [company, project, region, crew] = answer.books!.labels;
    assert.deepEqual([company.id, company.anyText, project.id, project.anyText], ['world', true, 'project', undefined]);
    assert.deepEqual(region.requiredOnEveryLine, { onlyIfUsed: true, eachValueMustBalance: false, refused: false });
    assert.deepEqual(crew.requiredOnEveryLine, { onlyIfUsed: true, eachValueMustBalance: false, refused: true }, 'required by its own switch, without a role');
    assert.equal(crew.anyText, undefined, 'its values are closed, and a report still takes no other text');
    assert.deepEqual(Object.keys(answer.model!.labelling!.where).sort((a, b) => a.localeCompare(b)), ['bill.create', 'invoice.create', 'journal.create', 'reconciliations.banklinesplit']);
  });

  test('a connection that sees totals only is told the idea, and no name out of the books', async () => {
    const answer = await capabilities(totalsOnly);
    assert.deepEqual(Object.keys(answer.model!), ['idea', 'rules']);
    assert.doesNotMatch(JSON.stringify(answer), /ROOF|Region/);
    assert.equal('supportReports' in answer.left!, false, 'not allowed is not the same as none left');
    const sales = await capabilities(salesOnly);
    assert.deepEqual(Object.keys(sales.model!.labelling!.where), ['invoice.create'], 'only where this connection may put one');
    assert.doesNotMatch(JSON.stringify(sales), /ROOF|Region/);
  });

  test('with one company only for assistants, no report by label is offered', async () => {
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: 'NORTHCO' });
    try {
      const { model } = await capabilities();
      assert.equal(model!.sideBySide, undefined);
      assert.doesNotMatch(JSON.stringify(model), /ROOF|YARD/);
      const refused = await report('by-label', { dimensionId: 'nothing', startDate: '2026-01-01', endDate: '2026-12-31' });
      assert.equal(refused.status, 403, refused.text);
      assert.doesNotMatch(refused.text, /Project|Region/, 'the refusal names no label');
    } finally {
      const { FieldValue } = await import('../server/db/firestore');
      await db.collection('workspaces').doc(ws).update({ assistantWorldScope: FieldValue.delete() });
    }
  });

  test('labels on lines and a shared line are recorded as told, and every report answers by them', async () => {
    const { model, books, bookReports } = await capabilities();
    const split = JSON.parse(/"splitAllocations": (\[.*?\])\. /.exec(model!.labelling!.split!)![1]) as unknown;
    const label = JSON.parse(/for example (\{.*?\})/.exec(model!.labelling!.form)![1]) as Record<string, string>;
    assert.deepEqual(label, { project: 'ROOF' });
    const prepared = await post('/drafts', { steps: [
      cost({ dimensions: { ...label, region: 'COAST' } }),
      cost({ splitAllocations: split }, {}, { splitAllocations: split }),
      cost({ dimensions: { project: 'YARD' } }, { dimensions: { project: 'ROOF' } }, { dimensions: { project: 'YARD' } }),
    ] }, token, 'labels-0001');
    assert.equal(prepared.status, 201, prepared.text);
    assert.deepEqual(prepared.json.steps.map(step => step.status), ['awaiting_person_review', 'awaiting_person_review', 'awaiting_person_review'], prepared.text);
    await accept(prepared.json.sandboxId);

    const roof = 10001 + 6001, yard = 4000 + 10001;
    const side = await report('by-label', { ...model!.sideBySide!.example.params });
    assert.equal(side.status, 200, side.text);
    assert.deepEqual(side.json.result.columns.map(column => [column.value, column.name, column.expenseCents]), [['ROOF', 'Roof repair', roof], ['YARD', 'Yard …1111', yard]]);
    assert.equal(side.json.result.total.expenseCents, 30003, 'the columns add up to the whole');
    assert.equal(side.json.result.booksCurrency, 'USD');

    const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
    const filtered = await report('profit-and-loss', { ...period, labels: 'project=ROOF' });
    assert.equal(filtered.status, 200, filtered.text);
    assert.equal(filtered.json.result.totals.amountCents, -roof);
    const both = await report('profit-and-loss', { ...period, labels: 'project=ROOF|YARD;region=NORTH*' });
    assert.equal(both.json.result.totals.amountCents, -10001, 'two labels at once, and a value with the ones under it');

    for (const name of books!.reportsByLabel) {
      const parameters = bookReports!.find(row => row.name === name)!.parameters;
      const dates = Object.fromEntries(Object.entries({ ...period, asOfDate: '2026-12-31' }).filter(([key]) => parameters.includes(key)));
      const answer = await report(name, { ...dates, labels: 'project=ROOF' });
      assert.equal(answer.status, 200, `${name}: ${answer.text}`);
      assert.match(answer.text, /project=ROOF/, name);
    }
    const one = await report('balance-sheet-by-label', { dimensionId: 'project', value: 'Roof repair', endDate: '2026-12-31' });
    assert.equal(one.status, 200, one.text);
    for (const answer of [one, side]) assert.doesNotMatch(answer.text, /123456789012|4111 1111/, 'a long number in the name of an account is cut');
    assert.match(side.text, /Materials …9012/);
    assert.equal(one.json.result.name, 'Roof repair');
  });

  test('the example of a whole bill is taken as it stands', async () => {
    const { action, input } = (await capabilities()).model!.labelling!.example!;
    const filled = JSON.parse(JSON.stringify(input).replaceAll('<id of the account>', `${ws}_exp`).replaceAll('<id of the vendor>', `${ws}_v`).replaceAll('<name>', 'Harbor Print Shop').replaceAll('<bill number>', 'B-77')) as object;
    const bill = await post('/drafts', { steps: [{ action, input: filled }] }, token, 'labels-0010');
    assert.equal(bill.status, 201, bill.text);
    assert.equal(bill.json.steps[0].status, 'awaiting_person_review', bill.text);
    await accept(bill.json.sandboxId);
    const side = await report('by-label', { dimensionId: 'project', startDate: '2026-03-01', endDate: '2026-03-31' });
    assert.deepEqual(side.json.result.columns.map(column => [column.value, column.expenseCents]), [['ROOF', 16002 + 60000], ['YARD', 14001 + 30000]]);
  });

  test('a connection that needs two-step sign-in first is not told the labels in a refusal', async () => {
    await db.collection('workspaces').doc(ws).update({ requireTwoStep: true });
    try {
      const refused = await report('by-label', { dimensionId: 'nothing', startDate: '2026-01-01', endDate: '2026-12-31' });
      assert.equal(refused.status, 403, refused.text);
      assert.doesNotMatch(refused.text, /Project|Region/);
    } finally { await db.collection('workspaces').doc(ws).update({ requireTwoStep: false }); }
  });

  test('a label or value that is not there is refused, never answered with zero', async () => {
    const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
    for (const [name, params] of [
      ['by-label', { dimensionId: 'colour', ...period }], ['by-label', period],
      ['balance-sheet-by-label', { dimensionId: 'project', value: 'NOWHERE', endDate: '2026-12-31' }],
      ['balance-sheet-by-label', { dimensionId: 'project', value: 'Unassigned', endDate: '2026-12-31' }],
      ['balance-sheet-by-label', { dimensionId: 'project', endDate: '2026-12-31' }],
      ['profit-and-loss', { ...period, labels: 'project=NOWHERE' }],
      ['by-label', { dimensionId: 'project', ...period, labels: 'region=NORTH' }],
    ] as Array<[string, Record<string, string>]>) {
      const answer = await report(name, params);
      assert.equal(answer.status, 400, `${name} ${JSON.stringify(params)}: ${answer.text}`);
    }
    assert.equal((await post('/books/report', { report: 'by-label', params: { dimensionId: 'project', ...period } }, totalsOnly)).status, 403);
  });

  test('an answer holds what the assistant needs, and nothing that is only for inside the program', async () => {
    const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
    const full = await report('profit-and-loss', period);
    assert.doesNotMatch(full.text, /titleHe|titleEs|headerHe|headerEs|emptyMessage/, 'one language, and no "nothing here" above real rows');
    const typo = await report('profit-and-loss', { ...period, labels: 'world=nobody' });
    assert.match(typo.text, /checkTheLabel/, 'zero under a label that takes any text says so');
    const { json: sheet } = await get('/reports/balance-sheet?endDate=2026-12-31');
    const assets = Object.keys((sheet as { assets: { accounts: object } }).assets.accounts);
    assert.ok(assets.length > 0);
    for (const id of assets) assert.ok((sheet as { accountNames: Record<string, { name: string }> }).accountNames[id].name, id);
    assert.equal(((await get('/reports/cash-flow?startDate=2026-01-01&endDate=2026-12-31')).json as { period: { basis: string } }).period.basis, 'cash');
    const questions = await get('/status/questions');
    assert.equal(questions.status, 200);
    assert.deepEqual((questions.json as { questions: unknown[] }).questions, []);
    const listed = await post('/books/list', { collection: 'vendors' });
    assert.doesNotMatch(listed.text, /"uid"/);
  });

  test('the first answer says which records there are and gives a short chart of accounts', async () => {
    const { books, grant } = await capabilities();
    assert.equal(books!.recordCounts!.chartAccounts, 3);
    assert.equal(books!.recordCounts!.loans, undefined, 'only what is used');
    assert.deepEqual(books!.accounts!.map(row => row.code), ['1000', '2000', '6000']);
    assert.equal(books!.accounts![2].name, 'Materials …9012');
    assert.equal(grant.newOperations, undefined);
    assert.equal((await capabilities(totalsOnly)).books, undefined);
  });

  test('a period in words is the same as its dates; what is still open is said on the bill', async () => {
    const year = String(new Date().getUTCFullYear());
    const inWords = await report('profit-and-loss', { period: 'this_year' });
    const inDates = await report('profit-and-loss', { startDate: `${year}-01-01`, endDate: `${year}-12-31` });
    assert.equal(inWords.status, 200, inWords.text);
    assert.deepEqual(inWords.json.result.totals, inDates.json.result.totals);
    assert.equal((await report('balance-sheet', { period: 'last_month' })).status, 200, 'the day it ends, for a report of one day');
    assert.equal((await report('profit-and-loss', { period: 'this_year', startDate: '2026-01-01' })).status, 400);
    assert.equal((await report('profit-and-loss', { period: 'soon' })).status, 400);
    await db.collection('bills').doc(`${ws}_b`).set({ id: `${ws}_b`, workspaceId: ws, vendorId: `${ws}_v`, status: 'partially_paid', amountCents: 9000, amountPaidCents: 2500, currency: 'USD', dueDate: '2026-04-01' });
    const bill = await post('/books/get', { collection: 'bills', id: `${ws}_b` });
    assert.match(bill.text, /"balanceDueCents":6500/);
    const sorted = await post('/books/list', { collection: 'bills', where: [{ field: 'balanceDueCents', op: '>', value: 0 }] });
    assert.equal(sorted.status, 400, sorted.text);
    assert.match(sorted.text, /cannot be filtered/);
  });

  test('an account that waits for approval can be worked on, and the same work sent again is found though its account is gone', async () => {
    const register = { action: 'chartaccount.register', input: { id: `${ws}_new`, name: 'Tools', code: '6100', type: 'expense', category: 'Expense' } };
    const first = await post('/drafts', { steps: [register] }, token, 'labels-0030');
    assert.equal(first.status, 201, first.text);
    const onNew = cost({ accountId: `${ws}_new` });
    const second = await post('/drafts', { steps: [onNew] }, token, 'labels-0031');
    assert.equal(second.status, 201, second.text);
    await makeAccount(db, `${ws}_soon_gone`, ws, '6200', 'Soon gone', 'expense', 'Expense');
    const steps = [cost({ accountId: `${ws}_soon_gone` })];
    assert.equal((await post('/drafts', { steps }, token, 'labels-0032')).status, 201);
    await db.collection('chartAccounts').doc(`${ws}_soon_gone`).delete();
    assert.equal((await post('/drafts', { steps }, token, 'labels-0032')).status, 200, 'answered as it stands');
  });

  test('a line on an account that is not there is refused; a field the books keep themselves is not offered', async () => {
    const wrong = cost({});
    (wrong.input.transaction.lines[0] as { accountId: string }).accountId = 'org';
    const refused = await post('/drafts', { steps: [wrong] }, token, 'labels-0020');
    assert.equal(refused.status, 422, refused.text);
    assert.equal(refused.json.code, 'ACCOUNT_NOT_FOUND');
    (wrong.input.transaction.lines[0] as { accountId: string }).accountId = '6000';
    const byNumber = await post('/drafts', { steps: [wrong] }, token, 'labels-0021');
    assert.match(byNumber.text, new RegExp(`"didYouMean":\\[\\{"id":"${ws}_exp"`));
    const line = (accountId: unknown) => { const step = cost({}); (step.input.transaction.lines[0] as { accountId: unknown }).accountId = accountId; return step; };
    assert.equal((await post('/drafts', { steps: [line('Repairs / Materials')] }, token, 'labels-0022')).status, 422, 'a name with a slash');
    assert.equal((await post('/drafts', { steps: [line(6000)] }, token, 'labels-0023')).status, 422, 'a number is not an id');
    // names are told only to a connection that may read them, and a hidden number cannot be guessed
    for (const [said, use] of [['materials', prepareOnly], ['materials 12345', token]] as const) {
      const told = await post('/drafts', { steps: [line(said)] }, use, `labels-${said.length}-guess`);
      assert.equal(told.status, 422, told.text);
      assert.doesNotMatch(told.text, /didYouMean/, said);
    }
    const found = await post('/actions/find', { words: 'new invoice' });
    assert.doesNotMatch(found.text, /"(uid|isLocked|lockedAt|paymentToken|reversalEventId|settledByRecordsCents|settledByRecordsBaseCents|amountPaidCents|approval)":\{/);
    assert.match(found.text, /"customerId":\{/);
    assert.doesNotMatch((await post('/actions/find', { words: 'label' })).text, /\bFlo\b/);
  });

  test('it adds a value as a draft; a new label is for a person, as before', async () => {
    const { labelling } = (await capabilities()).model!;
    assert.match(labelling!.newValue!, /workspace\.dimensionnodes/);
    assert.match(labelling!.newLabel!, /by a person in Settings/);
    const value = await post('/drafts', { steps: [{ action: 'workspace.dimensionnodes', input: { nodes: [{ dimensionId: 'project', id: 'POOL', description: 'Pool' }] } }] }, token, 'labels-0002');
    assert.equal(value.status, 201, value.text);
    const label = await post('/drafts', { steps: [{ action: 'workspace.dimensionaxes', input: { dimensions: [{ id: 'vehicle', name: 'Vehicle' }] } }] }, token, 'labels-0003');
    assert.equal(label.status, 403, label.text);
  });

  test('books that still use the built-in labels are explained too', async () => {
    const { books } = await capabilities(plainToken);
    assert.deepEqual(books!.labels.map(label => label.id), ['world', 'class', 'location', 'project']);
    assert.ok(books!.labels.every(label => label.anyText));
  });
});

test('periods in words: month ends, a leap year and a financial year that starts in April', () => {
  const april = { month: 4, day: 1 }, january = { month: 1, day: 1 };
  assert.deepEqual(periodDays('last_month', '2028-03-31', january), { startDate: '2028-02-01', endDate: '2028-02-29' });
  assert.deepEqual(periodDays('last_month', '2027-01-15', january), { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.deepEqual(periodDays('last_quarter', '2027-02-10', january), { startDate: '2026-10-01', endDate: '2026-12-31' });
  assert.deepEqual(periodDays('this_quarter', '2026-12-25', january), { startDate: '2026-10-01', endDate: '2026-12-31' });
  assert.deepEqual(periodDays('this_quarter', '2026-12-25', { month: 2, day: 1 }), { startDate: '2026-11-01', endDate: '2027-01-31' }, 'quarters of the financial year');
  assert.deepEqual(periodDays('last_quarter', '2026-12-25', { month: 2, day: 1 }), { startDate: '2026-08-01', endDate: '2026-10-31' });
  assert.deepEqual(periodDays('year_to_date', '2027-02-10', april), { startDate: '2026-04-01', endDate: '2027-02-10' });
  assert.deepEqual(periodDays('last_year', '2027-02-10', april), { startDate: '2025-04-01', endDate: '2026-03-31' });
  assert.deepEqual(periodDays('this_year', '2027-02-10', april), { startDate: '2026-04-01', endDate: '2027-03-31' });
});
