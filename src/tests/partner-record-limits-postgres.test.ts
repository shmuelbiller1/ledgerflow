/**
 * #1470 E14/E16 (docs/PLAN.md §21, §22): an outside assistant records inside the owner's limits, sharing the switch,
 * limits and marks of §20 step 3. On real PostgreSQL and the real routes: off at the start; the owner sets the amount;
 * record alone during prepare; prepare then record the same work by its number; a change in between is refused and
 * shown again; anything outside the limits waits as a draft; entries are marked through the connection, never as a
 * person's approval; and two sets of books stay apart.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { stepsOf } from '../server/db/pg/sandboxReviewStore';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';
import { partnerMayRecordCommand } from '../server/services/partnerRecording';
import { dayRateSource } from '../server/services/dayRateService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

interface DraftAnswer {
  code?: string; draftId: string; sandboxId: string; reviewUrl: string; created: boolean; recorded: boolean;
  recordedCount: number; revision: string; steps: Array<{ stepId: string; action: string; status: string; reason?: string }>;
  details?: { draft?: DraftAnswer; required?: string[] };
}

describe('Partner recording inside the owner’s limits (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const books = { USD: `ws_pl_usd_${tag}`, JPY: `ws_pl_jpy_${tag}`, KWD: `ws_pl_kwd_${tag}` };
  const owner = crypto.randomUUID(); const viewer = crypto.randomUUID();
  const mail = (name: string) => `${name}_${tag}@partnerlimits.test`;
  let db: Db; let server: Server | undefined; let base = ''; let ownerToken = ''; let viewerToken = '';
  let savedEnv: Record<string, string | undefined> = {};
  const readRate = dayRateSource.read;

  const post = async (path: string, body: unknown, token: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as DraftAnswer };
  };
  const connect = async (clientId: string, workspaceId = books.USD, operations: readonly string[] = PARTNER_OPERATION_NAMES) => {
    const made = await consentAgentGrant(db, workspaceId, { uid: owner, email: mail('owner') },
      { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations } as unknown as Parameters<typeof consentAgentGrant>[3]);
    const token = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    return { id: made.grant.id, token };
  };
  const setRecording = (grantId: string, body: unknown, token = ownerToken) =>
    request(base, 'PATCH', `/api/v1/workspaces/${books.USD}/connected-apps/${grantId}/recording`, token, body);
  const journal = (amountCents: number, description = 'Paper and pens', extra: Record<string, unknown> = {}) => ({
    action: 'journal.create',
    input: { transaction: { date: '2026-03-20', description, lines: [
      { accountId: `${books.USD}_exp`, amountCents }, { accountId: `${books.USD}_cash`, amountCents: -amountCents },
    ], ...extra } },
  });
  const entries = async (workspaceId = books.USD) =>
    (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs.map(doc => doc.data() as Record<string, unknown>);
  const prepare = (token: string, steps: unknown[], key: string) => post('/drafts', { steps }, token, { 'Idempotency-Key': key });
  const record = (token: string, draftId: string, body: unknown = {}) => post(`/drafts/${draftId}/record`, body, token);
  const asPerson = { user: { uid: owner, email: mail('owner'), admin: false }, headers: {} } as never;

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('partnerlimits');
    // no live rate service: a rate for another currency is missing unless a test gives one
    dayRateSource.read = async () => undefined;
    process.env.SESSION_SECRET = 'test-partner-limits-session-secret-0000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, mail('owner')); await insertUser(db, viewer, mail('viewer'));
    ownerToken = await mintJwt(owner, mail('owner')); viewerToken = await mintJwt(viewer, mail('viewer'));
    for (const [currency, id] of Object.entries(books)) {
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner', [viewer]: 'viewer' }, { currency, baseCurrency: currency });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
      await db.collection('vendors').doc(`${id}_v`).set({ id: `${id}_v`, workspaceId: id, name: 'Orchid Print Shop', status: 'active' });
      await db.collection('customers').doc(`${id}_c`).set({ id: `${id}_c`, workspaceId: id, name: 'Blue Heron Catering', status: 'active' });
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });

  after(async () => {
    dayRateSource.read = readRate;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [Object.values(books)]).catch(() => {});
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'vendors', 'customers', 'notifications', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [Object.values(books)]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('off at the start: work waits as a draft, and recording refuses until the owner confirms an amount', async () => {
    const app = await connect('off-app');
    const made = await prepare(app.token, [journal(1200, 'Waiting work')], 'off-0001');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false);
    assert.deepEqual(made.json.steps.map(step => step.status), ['awaiting_person_review']);
    assert.equal((await record(app.token, made.json.draftId, { revision: made.json.revision })).json.code, 'RECORDING_NOT_ENABLED');
    assert.equal((await entries()).length, 0);

    // only the owner, and only with an amount and the operations to record
    assert.equal((await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 5000 }, viewerToken)).status, 403);
    const noAmount = await setRecording(app.id, { mode: 'record_alone', enabled: true });
    assert.equal(noAmount.status, 400, noAmount.text);
    const prepareOnly = await connect('prepare-only', books.USD, ['capabilities.read', 'drafts.prepare', 'status.read']);
    const refused = await setRecording(prepareOnly.id, { mode: 'record_alone', enabled: true, askAboveCents: 5000 });
    assert.equal(refused.status, 409, refused.text);
    assert.equal((refused.json as { code?: string }).code, 'OPERATION_NOT_GRANTED');
    const stillDraft = await prepare(prepareOnly.token, [journal(100, 'No record operation')], 'noop-0001');
    assert.equal(stillDraft.status, 201, stillDraft.text);
    assert.equal((await record(prepareOnly.token, stillDraft.json.draftId, { revision: stillDraft.json.revision })).status, 403);
  });

  test('the limit is in the books’ own currency: exactly the amount is recorded, one unit more waits', async () => {
    const limits: Array<[keyof typeof books, number]> = [['USD', 50_000], ['JPY', 50_000], ['KWD', 12_500]];
    for (const [currency, limit] of limits) {
      const ws = books[currency];
      const made = await connect(`limit-${currency.toLowerCase()}`, ws);
      const set = await request(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${made.id}/recording`, ownerToken,
        { mode: 'record_alone', enabled: true, askAboveCents: limit });
      assert.equal(set.status, 200, set.text);
      const step = (cents: number, description: string) => ({ action: 'journal.create', input: { transaction: {
        date: '2026-03-20', description, lines: [{ accountId: `${ws}_exp`, amountCents: cents }, { accountId: `${ws}_cash`, amountCents: -cents }],
      } } });
      const prepared = await prepare(made.token, [step(limit, 'At the limit'), step(limit + 1, 'One above the limit')], `limit-${currency}-0001`);
      assert.equal(prepared.status, 201, prepared.text);
      assert.equal(prepared.json.recorded, false);
      assert.equal(prepared.json.recordedCount, 1);
      assert.deepEqual(prepared.json.steps.map(row => row.status), ['accepted', 'awaiting_person_review']);
      const saved = await entries(ws);
      assert.equal(saved.length, 1, `${currency}: only the step at the limit is recorded`);
      const origin = saved[0].entryOrigin as Record<string, unknown>;
      assert.deepEqual([origin.via, origin.app, origin.appId, origin.through, origin.switchedOnBy],
        ['app_record', `App limit-${currency.toLowerCase()}`, made.id, `App limit-${currency.toLowerCase()}`, owner]);
      assert.equal(saved[0].workspaceId, ws);
      assert.equal((saved[0].lines as Array<{ amountCents: number }>).reduce((sum, line) => Math.max(sum, line.amountCents), 0), limit);
      assert.equal((await stepsOf(db.pool, prepared.json.sandboxId)).filter(row => row.preview.submittedDraft === prepared.json.draftId && row.state === 'pending').length, 1);
    }
  });

  test('E14: a new customer, a missing comparison rate and a batch with doubt wait as drafts beside what was recorded', async () => {
    const app = await connect('rules-app');
    assert.equal((await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 5000 })).status, 200);
    const before = (await entries()).length;
    const steps = [
      journal(5000, 'Inside the limit'),
      { action: 'customer.create', input: { customer: { name: 'Lakeside Bakery', status: 'active' } } },
      journal(1000, 'Euro entry', { currency: 'EUR', exchangeRate: 1.1 }),
    ];
    const made = await prepare(app.token, steps, 'rules-0001');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recordedCount, 1);
    assert.deepEqual(made.json.steps.map(row => row.status), ['accepted', 'awaiting_person_review', 'awaiting_person_review']);
    const saved = await entries();
    assert.equal(saved.length, before + 1);
    assert.equal(saved.filter(entry => entry.description === 'Inside the limit').length, 1);
    const customers = await db.collection('customers').where('workspaceId', '==', books.USD).get();
    assert.equal(customers.docs.some(doc => doc.data().name === 'Lakeside Bakery'), false, 'the new customer is not created alone');
    // work that must never record alone
    for (const command of ['payment.creditrefund', 'payment.void', 'reconciliations.banklinepay', 'invoice.delete', 'period.close', 'reportschedule.send']) {
      assert.equal(partnerMayRecordCommand(command), false, command);
    }
    assert.equal(partnerMayRecordCommand('journal.create'), true);
  });

  test('E16: prepare, then record the same work by its number; changed work is refused and shown again', async () => {
    const app = await connect('approve-app');
    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
    const before = (await entries()).length;
    const made = await prepare(app.token, [journal(2500, 'Approved on the app screen')], 'approve-0001');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false, 'prepare alone records nothing');
    assert.ok(made.json.revision.length > 10);
    assert.equal((await entries()).length, before);

    const stale = await record(app.token, made.json.draftId, { revision: 'stale-effect' });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.json.code, 'DRAFT_CHANGED');
    assert.ok(stale.json.details?.draft?.steps.length, 'the current effect is shown again');
    assert.equal((await entries()).length, before);

    const done = await record(app.token, made.json.draftId, { revision: made.json.revision });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json.recorded, true);
    const saved = await entries();
    assert.equal(saved.length, before + 1);
    const recorded = saved.filter(entry => entry.description === 'Approved on the app screen');
    assert.equal(recorded.length, 1);
    const origin = recorded[0].entryOrigin as Record<string, unknown>;
    assert.deepEqual([origin.via, origin.app, origin.appId, origin.through, origin.switchedOnBy],
      ['app_record', 'App approve-app', app.id, 'App approve-app', owner]);
    assert.equal(JSON.stringify(origin).toLowerCase().includes('approved'), false, 'never marked as a person’s approval');
    const text = JSON.stringify(recorded[0]);
    assert.equal(text.includes('"approvedBy"'), false);

    // revision is required in the route and in the MCP schema
    const noRevision = await record(app.token, made.json.draftId, {});
    assert.equal(noRevision.status, 400, noRevision.text);
    assert.equal(noRevision.json.code, 'INVALID_INPUT');

    // the same record call again changes nothing
    const replay = await record(app.token, made.json.draftId, { revision: made.json.revision });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.json.recorded, true);
    assert.equal((await entries()).length, before + 1);

    // a person edits the prepared work between showing and recording: refused, current effect returned
    const edited = await prepare(app.token, [journal(3000, 'Before the edit')], 'approve-0002');
    const scope = { workspaceId: books.USD, sandboxId: edited.json.sandboxId };
    const review = await reviewSandbox(asPerson, scope, { kind: 'review' }, db);
    const step = review.steps.find(row => row.id === edited.json.steps[0].stepId)!;
    const changed = await reviewSandbox(asPerson, scope, {
      kind: 'edit', stepId: step.id, revision: review.revision,
      input: { transaction: { ...(step.input as { transaction: Record<string, unknown> }).transaction, description: 'Edited after showing' } },
    }, db);
    const editedStep = changed.steps.find(row => row.id === step.id);
    assert.equal((editedStep?.input as { transaction?: { description?: string } })?.transaction?.description, 'Edited after showing');
    const refused = await record(app.token, edited.json.draftId, { revision: edited.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'DRAFT_CHANGED');
    const refreshed = refused.json.details?.draft;
    assert.ok(refreshed?.revision, 'the changed draft is shown again with its revision');
    assert.notEqual(refreshed.revision, edited.json.revision);
    assert.equal((await entries()).length, before + 1);

    // after showing the refreshed revision and confirming again, the changed draft can be recorded
    const confirmed = await record(app.token, edited.json.draftId, { revision: refreshed.revision });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.recorded, true);
    assert.equal((await entries()).length, before + 2);
  });

  test('E16: outside the limits stays a draft with its link; turning the switch off or losing the grant stops it', async () => {
    const app = await connect('outside-app');
    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
    const before = (await entries()).length;
    const above = await prepare(app.token, [journal(5001, 'Too large')], 'outside-0001');
    const refused = await record(app.token, above.json.draftId, { revision: above.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'OUTSIDE_LIMITS');
    assert.equal(refused.json.details?.draft?.sandboxId, above.json.sandboxId);
    assert.match(String(refused.json.details?.draft?.reviewUrl), /#sandbox-review/);
    const newVendor = await prepare(app.token, [{ action: 'vendor.create', input: { vendor: { name: 'North Pier Tools', status: 'active' } } }], 'outside-0002');
    assert.equal((await record(app.token, newVendor.json.draftId, { revision: newVendor.json.revision })).json.code, 'OUTSIDE_LIMITS');
    const otherCurrency = await prepare(app.token, [journal(1000, 'Euro, not home', { currency: 'EUR', exchangeRate: 1.1 })], 'outside-0003');
    assert.equal((await record(app.token, otherCurrency.json.draftId, { revision: otherCurrency.json.revision })).json.code, 'OUTSIDE_LIMITS');
    assert.equal((await entries()).length, before);

    const inside = await prepare(app.token, [journal(4000, 'Inside before switch off')], 'outside-0004');
    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: false })).status, 200);
    const off = await record(app.token, inside.json.draftId, { revision: inside.json.revision });
    assert.equal(off.status, 409, off.text);
    assert.equal(off.json.code, 'RECORDING_NOT_ENABLED');
    assert.equal((await entries()).length, before);

    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
    await db.collection('agentGrants').doc(app.id).update({ status: 'revoked', revokedAt: new Date().toISOString() });
    assert.equal((await record(app.token, inside.json.draftId, { revision: inside.json.revision })).status, 401);
    assert.equal((await entries()).length, before);
  });

  test('P1-2: a payment recorded alone sends no thank-you email; an approved one still sends it', async () => {
    const app = await connect('thanks-app');
    const ws = books.USD;
    assert.equal((await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 5000 })).status, 200);
    await db.collection('workspaces').doc(ws).set({ reminderSettings: { enabled: false, daysAfterDue: [3], thankYou: true } }, { merge: true });
    await db.collection('customers').doc(`${ws}_c`).update({ email: mail('customer') });
    const invoiceId = `${ws}_inv_thanks_${tag}`;
    const invoiceId2 = `${ws}_inv_thanks2_${tag}`;
    const invoice = (id: string, number: string) => ({
      id, workspaceId: ws, customerId: `${ws}_c`, customerName: 'Blue Heron Catering', number,
      amountCents: 5000, amountPaidCents: 0, status: 'sent', currency: 'USD', date: '2026-03-01',
    });
    await db.collection('invoices').doc(invoiceId).set(invoice(invoiceId, 'INV-T1'));
    await db.collection('invoices').doc(invoiceId2).set(invoice(invoiceId2, 'INV-T2'));
    const sent: MailMessage[] = [];
    setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test', messageId: `m${sent.length}` }; });
    const payment = (id: string, amountCents: number) => ({ action: 'payment.receive', input: {
      customerId: `${ws}_c`, amountCents, paymentDate: '2026-03-20', cashAccountId: `${ws}_cash`, offsetAccountId: `${ws}_exp`,
      allocations: [{ documentType: 'invoice', documentId: id, amountCents }],
    } });
    try {
      const made = await prepare(app.token, [payment(invoiceId, 5000)], 'thanks-alone-0001');
      assert.equal(made.status, 201, made.text);
      assert.equal(made.json.recorded, true, made.text);
      assert.equal(sent.length, 0, 'recording alone sends no thank-you email');
      const emails = await db.collection('emailEvents').where('workspaceId', '==', ws).get();
      assert.equal(emails.docs.length, 0);

      // a person’s own approved payment still sends the thank-you email (record alone is a separate switch)
      assert.equal((await setRecording(app.id, { mode: 'record_alone', enabled: false })).status, 200);
      assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
      const approved = await prepare(app.token, [payment(invoiceId2, 5000)], 'thanks-app-0001');
      assert.equal(approved.status, 201, approved.text);
      assert.equal(approved.json.recorded, false, approved.text);
      const done = await record(app.token, approved.json.draftId, { revision: approved.json.revision });
      assert.equal(done.status, 200, done.text);
      assert.equal(sent.length, 1, 'a person’s approved payment still sends the thank-you email');
      assert.equal(sent[0].to, mail('customer'));
    } finally {
      setMailTransportForTests(null);
    }
  });

  test('E18: Flo’s own switch is the owner’s, needs an amount, and is written only through its own route', async () => {
    const set = (body: unknown, token = ownerToken) => request(base, 'PATCH', `/api/v1/workspaces/${books.JPY}/flo/recording`, token, body);
    assert.equal((await set({ enabled: true, askAboveCents: 5000 }, viewerToken)).status, 403);
    for (const body of [{ enabled: true }, { enabled: true, askAboveCents: 0 }, { enabled: true, askAboveCents: 5000, groups: ['payroll'] }, { enabled: true, askAboveCents: 5000, groups: ['sales', 'sales'] }, { enabled: true, askAboveCents: 5000, byUid: viewer }]) {
      assert.equal((await set(body)).status, 400, JSON.stringify(body));
    }
    const saved = await set({ enabled: true, askAboveCents: 5000, askAbovePerDayCents: 9000, groups: ['parties', 'sales'] });
    assert.equal(saved.status, 200, saved.text);
    const stored = async () => ((await db.collection('workspaces').doc(books.JPY).get()).data()?.scheduledWorkflows as Record<string, Record<string, unknown>>).floRecording!;
    const { at, ...row } = await stored();
    assert.ok(at);
    assert.deepEqual(row, { enabled: true, byUid: owner, askAboveCents: 5000, askAbovePerDayCents: 9000, currency: 'JPY', groups: ['sales', 'parties'] });
    // another kind of daily work keeps it, and turning it off keeps the choices for the next time
    assert.equal((await request(base, 'POST', `/api/v1/commands/workspace.scheduledwork`, ownerToken, { workspaceId: books.JPY, input: { work: 'bankMatching', on: true } })).status, 200);
    assert.equal((await stored()).askAboveCents, 5000);
    assert.equal((await set({ enabled: false })).status, 200);
    const off = await stored();
    assert.deepEqual([off.enabled, off.askAboveCents, off.groups], [false, 5000, ['sales', 'parties']]);
  });

  test('P2-5 and P2-6: a null day total is removed and an omitted one stays only in the same currency', async () => {
    const app = await connect('daily-app');
    const recordAlone = (answer: { json: unknown }) => ((answer.json as { grant?: { recording?: { recordAlone?: { askAbovePerDayCents?: number } } } }).grant?.recording?.recordAlone);
    const withDay = await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 5000, askAbovePerDayCents: 12000 });
    assert.equal(withDay.status, 200, withDay.text);
    assert.equal(recordAlone(withDay)?.askAbovePerDayCents, 12000);
    const kept = await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 6000 });
    assert.equal(kept.status, 200, kept.text);
    assert.equal(recordAlone(kept)?.askAbovePerDayCents, 12000, 'an omitted day total stays in the same currency');
    const removed = await setRecording(app.id, { mode: 'record_alone', enabled: true, askAboveCents: 6000, askAbovePerDayCents: null });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(recordAlone(removed)?.askAbovePerDayCents, undefined, 'null takes the day total away');
  });

  test('P2-7: work that changes during the review before recording waits and shows the new effect', async () => {
    const app = await connect('review-change-app');
    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
    const made = await prepare(app.token, [journal(2500, 'Changed during review')], 'review-change-0001');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false);
    await db.collection('workspaces').doc(books.USD).update({ lockDate: '2026-03-31' });
    try {
      const refused = await record(app.token, made.json.draftId, { revision: made.json.revision });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(refused.json.code, 'DRAFT_CHANGED', refused.text);
      assert.ok(refused.json.details?.draft?.revision);
      assert.notEqual(refused.json.details?.draft?.revision, made.json.revision);
      assert.equal((await entries()).filter(entry => entry.description === 'Changed during review').length, 0);
    } finally {
      await db.collection('workspaces').doc(books.USD).update({ lockDate: null });
    }
  });

  test('E16: the same work recorded at the same moment makes one entry, and another connection cannot record it', async () => {
    const app = await connect('race-app'); const other = await connect('other-app');
    assert.equal((await setRecording(app.id, { mode: 'through_app', enabled: true, askAboveCents: 5000 })).status, 200);
    const made = await prepare(app.token, [journal(2000, 'Recorded once')], 'race-0001');
    const otherTry = await record(other.token, made.json.draftId, { revision: made.json.revision });
    assert.equal(otherTry.status, 404, otherTry.text);
    const answers = await Promise.all([1, 2, 3].map(() => record(app.token, made.json.draftId, { revision: made.json.revision })));
    assert.ok(answers.some(answer => answer.status === 200 && answer.json.recorded), answers.map(answer => answer.text).join('\n'));
    for (const answer of answers.filter(row => row.status >= 300)) assert.equal(answer.json.code, 'DRAFT_CHANGED', answer.text);
    const saved = (await entries()).filter(entry => entry.description === 'Recorded once');
    assert.equal(saved.length, 1, 'one entry, recorded once');
  });
});
