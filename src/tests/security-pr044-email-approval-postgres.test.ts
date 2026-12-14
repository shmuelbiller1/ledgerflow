/** PR-044 re-audit: real sign-in/HTTP/PG, with only the external mail transport replaced. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, it, type TestContext } from 'node:test';
import pg from 'pg';
import { describePostgresEs256 } from './helpers/es256LiveHarness';
import { makeApiKey } from './helpers/secHarness';
import { API_KEY_SCOPE_IDS } from '../lib/apiScopes';
import { pdfText } from './helpers/pdfText';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { emailInvoice } from '../server/services/documentEmailService';
import { captureEffects } from '../server/services/sandboxEffects';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';

const tables = ['invoices', 'customers', 'transactions', 'emailEvents', 'auditLogs', 'outboxEvents', 'notifications', 'idempotencyKeys'];
describePostgresEs256('PR-044 email authority re-audit (HTTP/PostgreSQL)', 'pr044pg', [], [...tables, 'apiKeys'], getCtx => {
  afterEach(async () => { await flushScheduledOutboxDrains(); setMailTransportForTests(null); });
  async function setup(t: TestContext, requestedBy?: string) {
    const f = getCtx();
    const id = `${f.wsA}_${randomUUID().slice(0, 8)}`;
    await f.db.doc(`workspaces/${f.wsA}`).update({ twoPersonRule: true, invoiceApproval: { enabled: true, thresholdCents: 10000 }, approvalDelegates: [] });
    await f.db.doc(`customers/${id}`).set({ workspaceId: f.wsA, name: 'Buyer', email: 'approval@example.test' });
    await f.db.doc(`invoices/${id}`).set({ workspaceId: f.wsA, uid: f.uids.accountantA, customerId: id, number: id, currency: TEST_CURRENCY,
      status: 'pending', date: '2026-10-01', dueDate: '2026-10-31', amountCents: 50000,
      approval: { state: 'awaiting', thresholdCents: 10000, requestedBy: requestedBy || f.uids.accountantA, requestedAt: '2026-10-01T00:00:00.000Z' } });
    const mails: MailMessage[] = [];
    setMailTransportForTests(async mail => { mails.push(mail); return { delivered: true, provider: 'test', messageId: `test-${id}` }; });
    const reader = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await reader.connect(); t.after(() => reader.end());
    const snapshot = async () => {
      const state: Record<string, unknown> = {};
      for (const table of tables) state[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[f.wsA, f.wsB]])).rows;
      return state;
    };
    const send = (token?: string, extra = {}) => f.call('POST', `/api/v1/workspaces/${f.wsA}/emails/invoices/${id}`, token, { template: 'invoice', ...extra });
    const stored = async () => (await reader.query('SELECT data FROM public.invoices WHERE id=$1', [id])).rows[0].data;
    return { ...f, id, mails, snapshot, send, stored, reader };
  }
  it('the preparer cannot approve by email; wrong role, workspace and unsigned requests leave both books and provider untouched', async t => {
    const f = await setup(t);
    // All issued scopes still lack write:workspaces: this is a scope-only
    // refusal, not evidence that a workspace key reached approval logic.
    const key = await makeApiKey(f.db, `lf_id_${f.wsA}_${randomUUID().slice(0, 8)}`, f.wsA, f.uids.accountantA, [...API_KEY_SCOPE_IDS]);
    const before = await f.snapshot();
    for (const [token, status] of [[f.tokens.accountantA, 409], [key, 403], [f.tokens.bookkeeperA, 409], [f.tokens.viewerA, 403], [f.tokens.ownerB, 403], [undefined, 401]] as const) {
      const result = await f.send(token);
      assert.equal(result.status, status, result.text);
      await flushScheduledOutboxDrains();
      assert.deepEqual(await f.snapshot(), before);
      assert.equal(f.mails.length, 0);
    }
    // Callers cannot promote themselves to the job's trusted system identity.
    assert.equal((await f.send(f.tokens.accountantA, { system: true })).status, 400);
    const sent = await f.send(f.tokens.ownerA);
    assert.equal(sent.status, 200, sent.text);
    assert.equal(f.mails.length, 1);
    const invoice = await f.stored();
    assert.equal(invoice.approval.state, 'approved');
    assert.equal(invoice.approval.decidedBy, f.uids.ownerA);
    assert.equal(invoice.amountCents, 50000);
    assert.deepEqual((await f.snapshot()).transactions, before.transactions, 'sending changes no journals');
  });
  it('a live delegated bookkeeper can sign for a different preparer, but expiry and self-preparation still refuse', async t => {
    const f = await setup(t);
    const workspace = f.db.doc(`workspaces/${f.wsA}`);
    const delegate = (until: string) => workspace.update({ approvalDelegates: [{ from: f.uids.ownerA, to: f.uids.bookkeeperA, until }] });
    await delegate('2000-01-01');
    const before = await f.snapshot();
    assert.equal((await f.send(f.tokens.bookkeeperA)).status, 409);
    assert.deepEqual(await f.snapshot(), before);
    await delegate('2999-12-31');
    await f.db.doc(`invoices/${f.id}`).update({ 'approval.requestedBy': f.uids.bookkeeperA });
    const ownBefore = await f.snapshot();
    const own = await f.send(f.tokens.bookkeeperA);
    assert.equal(own.status, 409, own.text);
    assert.equal(f.mails.length, 0);
    assert.deepEqual(await f.snapshot(), ownBefore);
    await f.db.doc(`invoices/${f.id}`).update({ 'approval.requestedBy': f.uids.accountantA });
    const sent = await f.send(f.tokens.bookkeeperA);
    assert.equal(sent.status, 200, sent.text);
    assert.equal(f.mails.length, 1);
    assert.equal((await f.stored()).approval.decidedBy, f.uids.bookkeeperA);
  });
  it('the scheduled sender cannot leak a held invoice even if a stale job selected it; a genuinely approved invoice still sends', async t => {
    const f = await setup(t);
    const input = { workspaceId: f.wsA, invoiceId: f.id, uid: 'system', system: true, template: 'reminder' as const, baseUrl: 'https://app.example.test' };
    const before = await f.snapshot();
    await assert.rejects(emailInvoice(f.db, input), { status: 409 });
    assert.equal(f.mails.length, 0);
    assert.deepEqual(await f.snapshot(), before);
    await f.db.doc(`invoices/${f.id}`).update({ approval: { state: 'approved', thresholdCents: 10000, decidedBy: f.uids.ownerA } });
    await emailInvoice(f.db, input);
    assert.equal(f.mails.length, 1);
    assert.equal((await f.stored()).approval.decidedBy, f.uids.ownerA, 'the job never signs an approval');
  });
  it('Israeli dunning checks the claim and concurrent edits before taking an original; successful delivery carries ORIGINAL then TRUE COPY', async t => {
    const f = await setup(t);
    await f.db.doc(`invoices/${f.id}`).update({ dueDate: new Date(Date.now() - 8 * 86_400_000).toISOString().slice(0, 10) });
    await f.db.doc(`workspaces/${f.wsA}`).update({ timezone: 'UTC', taxProfiles: { books: { place: { country: 'IL' } } },
      approvalDelegates: [{ from: f.uids.ownerA, to: f.uids.bookkeeperA, until: '2999-12-31' }] });
    const claimId = `dunning-${createHash('sha256').update(JSON.stringify([f.wsA, f.id, 1])).digest('hex')}`;
    const claim = f.db.doc(`emailEvents/${claimId}`);
    await claim.set({ workspaceId: f.wsA, invoiceId: f.id, event: 'pending', attempt: 1 });
    const before = await f.snapshot();
    const claimed = await f.send(f.tokens.bookkeeperA, { template: 'dunning', language: 'en' });
    assert.equal(claimed.status, 409, claimed.text);
    assert.equal(f.mails.length, 0);
    assert.deepEqual(await f.snapshot(), before, 'a refused claim cannot consume originalIssuedAt');
    await claim.delete();
    // A genuine independent connection changes the invoice just before the
    // service's first transaction; retain the production claim/hash check.
    const originalRun = f.db.runTransaction.bind(f.db);
    let changed = false;
    f.db.runTransaction = async (work, options) => {
      if (!changed) {
        changed = true;
        await f.reader.query(`UPDATE public.invoices SET data = jsonb_set(data, '{description}', '"changed independently"'::jsonb) WHERE id=$1`, [f.id]);
      }
      return originalRun(work, options);
    };
    try {
      const stale = await f.send(f.tokens.bookkeeperA, { template: 'dunning', language: 'en' });
      assert.equal(stale.status, 409, stale.text);
      assert.match(stale.text, /no longer eligible/);
      assert.equal((await f.stored()).originalIssuedAt, undefined);
      assert.equal((await claim.get()).exists, false);
      assert.equal(f.mails.length, 0);
    } finally { f.db.runTransaction = originalRun; }
    const sent = await f.send(f.tokens.bookkeeperA, { template: 'dunning', language: 'en' });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(f.mails.length, 1);
    assert.match(pdfText(f.mails[0].attachments![0].content as Buffer).replace(/\s+/g, ' '), /ORIGINAL/);
    assert.ok((await f.stored()).originalIssuedAt);
    assert.equal((await f.stored()).approval.decidedBy, f.uids.bookkeeperA);
    const copy = await f.send(f.tokens.bookkeeperA);
    assert.equal(copy.status, 200, copy.text);
    assert.equal(f.mails.length, 2);
    assert.match(pdfText(f.mails[1].attachments![0].content as Buffer).replace(/\s+/g, ' '), /TRUE COPY/);
  });

  it('sandbox effect capture refuses invoice mail before provider or live writes', async t => {
    const f = await setup(t);
    const before = await f.snapshot();
    await assert.rejects(captureEffects(f.db, () => emailInvoice(f.db, { workspaceId: f.wsA, invoiceId: f.id, uid: f.uids.ownerA, template: 'invoice', baseUrl: 'https://app.example.test' })), { code: 'SANDBOX_OUTSIDE_EFFECT' });
    assert.equal(f.mails.length, 0);
    assert.deepEqual(await f.snapshot(), before);
  });
});
