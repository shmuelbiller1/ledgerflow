/**
 * #1470 H08: the month-end checklist for Flo and connected apps, on real PostgreSQL and the real routes. It is the list
 * of the Month-End Close screen, names the records behind each step, follows what a person signs off, and an app can
 * read it but neither sign off nor close.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { buildCloseChecklist, type CloseChecklistInput } from '../lib/closeChecklist';
import { shapeAgentToolResult } from '../server/services/assistantFieldPolicy';
import { runDailyMonthEndWorkflow } from '../server/services/scheduledWorkflows';

type Row = { id: string; depth?: number; cells: Record<string, string | number | null> };
type Report = { rows: Row[]; metadata: { month: string; monthIs: string; readyToClose: boolean; stepsLeft: string[]; recordsNotNamed: number } };

describe('the month-end checklist as a report', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_close_${tag}`, owner = crypto.randomUUID(), mail = `owner_${tag}@close.test`;
  const savedEnv = saveEnv();
  let db: Db; let server: Server | undefined; let base = ''; let token = ''; let app = '';

  const put = (table: string, id: string, data: Record<string, unknown>) => db.collection(table).doc(`${id}_${tag}`).set({ id: `${id}_${tag}`, uid: owner, workspaceId: ws, createdAt: '2026-11-01T00:00:00.000Z', ...data });
  const entry = (id: string, date: string, status: string) => put('transactions', id, { date, status, description: 'Private words of the owner', currency: 'JPY', totalAmountCents: 900,
    lines: [{ accountId: `${ws}_exp`, amountCents: 900 }, { accountId: `${ws}_cash`, amountCents: -900 }] });
  const person = async (query = '') => {
    const answer = await request(base, 'GET', `/api/v1/reports/registry/month-end-checklist?workspaceId=${ws}${query}`, token);
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return answer.json as unknown as Report;
  };
  const outside = async (params: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/v1/agent/v1/books/report`, { method: 'POST', headers: { Authorization: `Bearer ${app}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, body: JSON.stringify({ report: 'month-end-checklist', params }) });
    return { status: response.status, text: await response.text() };
  };
  const steps = (report: Report) => Object.fromEntries(report.rows.filter(row => !row.depth).map(row => [row.id, `${row.cells.state} ${row.cells.count}`]));
  const command = async (name: string, input: unknown) => {
    const answer = await request(base, 'POST', `/api/v1/commands/${name}`, token, { workspaceId: ws, input });
    assert.ok(answer.status < 300, JSON.stringify(answer.json));
  };

  before(async () => {
    setTestEnv('month-end-checklist');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server');
    db = getDb();
    await insertUser(db, owner, mail);
    token = await mintJwt(owner, mail);
    await makeWorkspace(db, ws, 'Small Bakery', owner, { [owner]: 'owner' });
    await db.collection('workspaces').doc(ws).update({ currency: 'JPY', timezone: 'UTC', scheduledWorkflows: { monthEndChecklist: { enabled: true, byUid: owner, at: '2026-11-01T00:00:00.000Z' } },
      closeSteps: [{ id: 'cs_oven01', title: 'Count the flour', frequency: 'monthly' }, { id: 'cs_oven02', title: 'File the yearly return', frequency: 'yearly' }] });
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Supplies', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    await entry('flagged', '2026-11-05', 'flagged');
    await entry('fine', '2026-11-06', 'completed');
    await entry('october', '2026-10-07', 'flagged');
    await put('bankLines', 'open', { date: '2026-11-09', description: 'Private words of the bank', amountCents: -900, status: 'pending' });
    await put('bankLines', 'ignored', { date: '2026-11-10', description: 'Twice', amountCents: -900, status: 'ignored' });
    await put('invoices', 'draft', { number: 'INV-7', date: '2026-11-11', dueDate: '2026-11-30', status: 'draft', amountCents: 500, currency: 'JPY', customerName: 'Private name' });
    ({ server, base } = await startServer(createApp as CreateApp));
    const made = await consentAgentGrant(db, ws, { uid: owner, email: mail }, { clientId: `close-${tag}`, clientName: 'Close helper', purpose: 'Preparing the month end', operations: ['capabilities.read', 'books.read', 'drafts.prepare'] } as unknown as Parameters<typeof consentAgentGrant>[3]);
    app = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      for (const table of ['transactions', 'bankLines', 'invoices', 'periods', 'notifications', 'chartAccounts']) await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    }
    restoreEnv(savedEnv);
  });

  test('every step says what is left and names the records, as the screen counts them', async () => {
    const report = await person('&asOfDate=2026-11-15');
    // the draft invoice names what it is, so the row can open the invoice and not the document store
    const draftRow = (report.rows as Array<{ id: string; drilldown?: unknown }>).find(row => row.id === `drafts:invoices:draft_${tag}`);
    assert.deepEqual(draftRow?.drilldown, { kind: 'document', targetId: `draft_${tag}`, recordType: 'invoice' });
    assert.deepEqual(steps(report), {
      drafts: 'blocks closing 1', categorize: 'done 0', reconcile: 'needs attention 1', 'trial-balance': 'done 0',
      'duplicate-entry': 'done 0', 'negative-savings': 'done 0', 'personal-cost': 'done 0', 'missing-company': 'done 0', anomalies: 'needs attention 1',
      aging: 'done 0', depreciation: 'done 0', postings: 'done 0', 'step:cs_oven01': 'needs attention 0',
    });
    assert.deepEqual(report.rows.filter(row => row.depth).map(row => [row.id, row.cells.record, row.cells.date]), [
      [`drafts:invoices:draft_${tag}`, 'INV-7', '2026-11-11'],
      [`reconcile:bankLines:open_${tag}`, `open_${tag}`, '2026-11-09'],
      [`anomalies:transactions:flagged_${tag}`, `flagged_${tag}`, '2026-11-05'],
    ]);
    assert.deepEqual(report.metadata, { month: '2026-11', monthIs: 'open', readyToClose: false, stepsLeft: ['drafts', 'reconcile', 'anomalies', 'step:cs_oven01'], agreements: [], recordsNotNamed: 0 });
    const rows = async (table: string) => (await db.collection(table).where('workspaceId', '==', ws).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }));
    const screen = buildCloseChecklist({ month: '2026-11', baseCurrency: 'JPY', transactions: await rows('transactions'), bankLines: await rows('bankLines'), invoices: await rows('invoices'), bills: [] } as unknown as CloseChecklistInput);
    assert.deepEqual(screen.map(item => [item.id, item.count, item.detail]), report.rows.filter(row => !row.depth && !row.id.startsWith('step:')).map(row => [row.id, row.cells.count, row.cells.detail]));
  });

  test('a connected app and Flo read the same steps, without anybody\'s words; an app cannot sign off or close', async () => {
    const { status, text } = await outside({ asOfDate: '2026-11-30' });
    assert.equal(status, 200, text);
    const read = (JSON.parse(text) as { result: Report }).result;
    assert.deepEqual(steps(read), steps(await person('&asOfDate=2026-11-01')));
    assert.doesNotMatch(text, /Private/);
    const flo = shapeAgentToolResult('run_report', read, 'registry/month-end-checklist') as { steps: Array<{ step: string; state: string; leftCount: number; records: unknown[] }> };
    assert.deepEqual(flo.steps[2], { step: 'Bank lines matched', state: 'needs attention', leftCount: 1, records: [{ collection: 'bankLines', id: `open_${tag}`, number: `open_${tag}`, date: '2026-11-09' }] });
    assert.equal((await outside({ month: '2026-11' })).status, 400, 'a parameter it does not take is refused');
    for (const [action, input] of [['period.signoff', { month: '2026-11', itemId: 'reconcile' }], ['period.close', { month: '2026-11', mode: 'soft' }]] as const) {
      const response = await fetch(`${base}/api/v1/agent/v1/drafts`, { method: 'POST', headers: { Authorization: `Bearer ${app}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ steps: [{ action, input }] }) });
      assert.ok(response.status >= 400, `${action}: ${response.status}`);
    }
  });

  test('Flo asking for the report as a file is told how to get one, and never waits for an answer that does not come', { timeout: 20_000 }, async () => {
    const { executeAgentRead } = await import('../server/services/agentOperations');
    const workspace = (await db.collection('workspaces').doc(ws).get()).data()!;
    const read = (params: Record<string, unknown>) => executeAgentRead({ user: { uid: owner }, workspaceId: ws, workspace, policy: 'live-assistant' },
      { live: db, books: db, workspaceId: ws, sandboxId: '' }, 'run_report', { report: 'registry/month-end-checklist', params: { asOfDate: '2026-11-15', ...params } },
      { cache: { read: async (_name, _args, run) => ({ value: (await run()).value, hit: false }) } });
    for (const format of ['csv', 'xlsx']) {
      await assert.rejects(read({ format }), { code: 'REPORT_FILE_NOT_HERE', message: /figures only.*Reports/ }, format);
    }
    assert.deepEqual(((await read({ format: 'json' })).body as Report).rows.length, ((await read({})).body as Report).rows.length);
  });

  test('the nightly notice says what is left, once when the month ended and once after a week', async () => {
    const notices = async () => (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data()).sort((a, b) => String(a.message).localeCompare(String(b.message)));
    await runDailyMonthEndWorkflow(db, { today: '2026-12-01' });
    await runDailyMonthEndWorkflow(db, { today: '2026-12-02' });
    assert.equal((await notices()).length, 1);
    assert.match(String((await notices())[0].message), /steps left: 4\): Close 2026-11; .*\(1 left\).*Nothing was posted/);
    assert.equal((await notices())[0].linkTab, 'month-end-close');
    await runDailyMonthEndWorkflow(db, { today: '2026-12-09' });
    await runDailyMonthEndWorkflow(db, { today: '2026-12-20' });
    assert.equal((await notices()).length, 2);
  });

  test('what a person signs off is no longer left; the month is ready when nothing is, and quiet once closed', async () => {
    await db.collection('invoices').doc(`draft_${tag}`).delete();
    for (const itemId of ['reconcile', 'anomalies', 'step:cs_oven01']) await command('period.signoff', { month: '2026-11', itemId });
    const ready = await person('&asOfDate=2026-11-15');
    assert.equal(steps(ready).reconcile, 'signed off 1');
    assert.deepEqual([ready.metadata.readyToClose, ready.metadata.stepsLeft], [true, []]);
    await command('period.close', { month: '2026-11', mode: 'soft' });
    assert.equal((await person('&asOfDate=2026-11-15')).metadata.monthIs, 'soft');
    await db.pool.query('delete from public.notifications where workspace_id = $1', [ws]);
    await runDailyMonthEndWorkflow(db, { today: '2026-12-21' });
    assert.equal((await db.collection('notifications').where('workspaceId', '==', ws).get()).docs.length, 0);
  });
});
