/**
 * Customer portal (K-27): writers make, replace and turn off a customer's link; the link shows only
 * that customer's issued invoices (no drafts, voids, or invoices still waiting for approval; paid ones
 * from the last 12 months), what is still due, and a pay page for each open one; an old or turned-off
 * link shows nothing. The database part runs when LF_TEST_DATABASE_URL is set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';
import { pdfText } from './helpers/pdfText';

const url = process.env.LF_TEST_DATABASE_URL;
describe('Customer portal (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_portal_${crypto.randomBytes(4).toString('hex')}`;
  const id = (name: string) => `${ws}_${name}`;
  let db: Firestore;
  let server: Server;
  let base = '';
  const link = (uid: string, method: string, customer = id('acme'), headers: Record<string, string> = {}) =>
    fetch(`${base}/api/v1/workspaces/${ws}/customers/${customer}/portal-link`, { method, headers: { 'x-test-uid': uid, ...headers } });
  const read = async (uid: string, customer = id('acme')) => (await (await link(uid, 'GET', customer)).json()) as { token?: string };
  const invoicePage = async (code: string) => (await fetch(`${base}/api/v1/invoices/public/${code}`)).status;
  const rowOf = async (table: string, docId: string) => (await db.collection(table).doc(docId).get()).data();
  const view = async (token: string) => {
    const res = await fetch(`${base}/api/v1/invoices/public/portal/${token}`);
    return { status: res.status, body: await res.json() as { business?: string; customer?: string; owedCents?: number; invoices?: Array<{ number: string; dueCents: number; status: string; payPath: string }> } };
  };
  const invoice = (name: string, data: Record<string, unknown>) => db.collection('invoices').doc(id(name)).set({ workspaceId: ws, customerId: id('acme'), customerName: 'Acme', currency: 'USD', ...data });

  before(async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Portal Co', currency: 'USD', members: ['owner-1', 'book-1', 'view-1'], roles: { 'book-1': 'bookkeeper', 'view-1': 'viewer' }, invoiceApproval: { enabled: true, thresholdCents: 1000000 } });
    await db.collection('customers').doc(id('acme')).set({ workspaceId: ws, name: 'Acme' });
    await db.collection('customers').doc(id('beta')).set({ workspaceId: ws, name: 'Beta' });
    await invoice('open', { number: 'INV-1', date: '2026-09-01', dueDate: '2026-09-30', status: 'sent', amountCents: 50000, amountPaidCents: 10000 });
    await invoice('later', { number: 'INV-2', date: '2026-10-01', dueDate: '2099-10-31', status: 'sent', amountCents: 20000 });
    await invoice('paid', { number: 'INV-0', date: '2026-08-01', dueDate: '2026-08-31', status: 'paid', amountCents: 7000, amountPaidCents: 7000 });
    await invoice('oldpaid', { number: 'INV-OLD', date: '2024-01-01', status: 'paid', amountCents: 100, amountPaidCents: 100 });
    await invoice('draft', { number: 'DRAFT', date: '2026-10-02', status: 'draft', amountCents: 999 });
    await invoice('void', { number: 'VOID', date: '2026-10-02', status: 'void', amountCents: 999 });
    await invoice('big', { number: 'BIG', date: '2026-10-02', status: 'sent', amountCents: 5000000, approval: { state: 'awaiting' } });
    await db.collection('invoices').doc(id('theirs')).set({ workspaceId: ws, customerId: id('beta'), number: 'BETA-1', status: 'sent', amountCents: 300, date: '2026-10-01' });
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { publicInvoiceRouter } = await import('../server/routes/publicInvoiceRoutes');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/invoices/public', publicInvoiceRouter);
    app.use((req, _res, next) => {
      const key = req.header('x-test-api-key');
      (req as unknown as { user: { uid: string; developerWorkspaceId?: string } }).user = { uid: String(req.header('x-test-uid')), ...(key ? { developerWorkspaceId: key } : {}) };
      next();
    });
    app.use('/api/v1/workspaces', workspaceRouter);
    const { handlePdfRequest } = await import('../server/routes/documentRoutes');
    app.get('/pdf/:type/:id', (req, res) => handlePdfRequest(req, res));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['publicLinkCodes', 'invoices', 'customers', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  let token = '';
  test('writers make a link; a viewer may not', async () => {
    assert.equal((await link('view-1', 'POST')).status, 403);
    const res = await link('book-1', 'POST');
    assert.equal(res.status, 200);
    token = ((await res.json()) as { token: string }).token;
    assert.match(token, /^cp_[a-f0-9]{48}$/);
  });

  test('the link shows only this customer\'s issued invoices, what is due, and a pay page for the open ones', async () => {
    const { status, body } = await view(token);
    assert.equal(status, 200);
    assert.deepEqual([body.business, body.customer, body.owedCents], ['Portal Co', 'Acme', 60000]);
    assert.deepEqual(body.invoices?.map(i => [i.number, i.dueCents, i.status]), [['INV-1', 40000, 'overdue'], ['INV-2', 20000, 'open'], ['INV-0', 0, 'paid']],
      'no draft, void, invoice waiting for approval, other customer, or paid invoice older than a year');
    assert.match(body.invoices![0].payPath, /^\/i\/pay_[a-f0-9]{64}$/);
    const kept = await rowOf('publicLinkCodes', `pay_${id('open')}`);
    assert.equal(`/i/${kept?.code}`, body.invoices![0].payPath, 'the pay page code is kept in the server-only table');
    assert.equal((await rowOf('invoices', id('open')))?.paymentToken, undefined, 'not on the invoice members read');
    assert.equal((await view(token)).body.invoices![0].payPath, body.invoices![0].payPath, 'the same code next time');
    assert.equal(await invoicePage(String(kept?.code)), 200);
  });

  test('the code is not on the customer row; writers can ask for the link, viewers and API keys cannot', async () => {
    assert.equal((await rowOf('customers', id('acme')))?.portalToken ?? null, null);
    assert.equal((await read('book-1')).token, token);
    assert.equal((await link('view-1', 'GET')).status, 403);
    assert.equal((await link('book-1', 'GET', id('acme'), { 'x-test-api-key': ws })).status, 403);
    assert.equal((await read('book-1', id('beta'))).token, '');
  });

  test('a new link replaces the old one; turning it off ends it; a malformed token shows nothing', async () => {
    const fresh = ((await (await link('owner-1', 'POST')).json()) as { token: string }).token;
    assert.equal((await view(token)).status, 404);
    assert.equal((await view(fresh)).status, 200);
    assert.equal((await link('book-1', 'DELETE')).status, 200);
    assert.equal((await view(fresh)).status, 404);
    assert.equal((await view('cp_nothex')).status, 404);
    const audit = (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs.map(d => d.data().action);
    assert.deepEqual(audit.filter(a => String(a).startsWith('CUSTOMER_PORTAL')).sort(), ['CUSTOMER_PORTAL_LINK', 'CUSTOMER_PORTAL_LINK', 'CUSTOMER_PORTAL_LINK_OFF']);
  });

  test('links sent before the codes moved still open, until replaced or turned off', async () => {
    const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');
    const oldPortal = `cp_${hex(24)}`;
    const oldPay = `pay_${hex(32)}`;
    await db.collection('customers').doc(id('old')).set({ workspaceId: ws, name: 'Old', portalToken: oldPortal });
    await invoice('oldinv', { customerId: id('old'), number: 'INV-9', date: '2026-10-01', status: 'sent', amountCents: 900, paymentToken: oldPay });
    assert.equal(await invoicePage(oldPay), 200);
    const seen = await view(oldPortal);
    assert.deepEqual([seen.status, seen.body.invoices?.[0].payPath], [200, `/i/${oldPay}`], 'the sent code is the one kept');
    assert.equal(await invoicePage(oldPay), 200);
    assert.equal((await read('book-1', id('old'))).token, oldPortal);
    assert.equal((await link('book-1', 'DELETE', id('old'))).status, 200);
    assert.equal((await view(oldPortal)).status, 404, 'turned off, though the field was never touched by an older copy');
    // a stale copy of the row written back does not revive it
    await db.collection('customers').doc(id('old')).update({ portalToken: oldPortal });
    assert.equal((await view(oldPortal)).status, 404);
    assert.equal((await read('book-1', id('old'))).token, '');
  });

  test('merging customers keeps the sent link and its scope; the kept customer\'s own link wins', async () => {
    const { mergeContacts } = await import('../server/services/contactMergeService');
    const code = () => `cp_${crypto.randomBytes(24).toString('hex')}`;
    const [fromRow, fromField, own] = [code(), code(), code()];
    const party = (name: string, more: Record<string, unknown> = {}) => db.collection('customers').doc(id(name)).set({ workspaceId: ws, name: `Merge ${name}`, ...more });
    const merge = (keepId: string, mergeId: string) => mergeContacts(db, { workspaceId: ws, uid: 'owner-1', side: 'customer', keepId: id(keepId), mergeId: id(mergeId), confirmSameBusiness: true });
    await party('keep1');
    await party('dup1');
    await db.collection('publicLinkCodes').doc(`portal_${id('dup1')}`).set({ workspaceId: ws, kind: 'customer', recordId: id('dup1'), code: fromRow });
    await merge('keep1', 'dup1');
    assert.deepEqual([(await view(fromRow)).status, (await read('book-1', id('keep1'))).token], [200, fromRow]);
    assert.equal((await rowOf('customers', id('keep1')))?.portalToken ?? null, null);

    await party('keep2');
    await party('dup2', { portalToken: fromField, portalWorldId: 'north' });
    await merge('keep2', 'dup2');
    assert.deepEqual([(await view(fromField)).status, (await rowOf('customers', id('keep2')))?.portalWorldId], [200, 'north']);
    // an older copy of the customer row restored over it does not widen the link
    await db.collection('customers').doc(id('keep2')).update({ portalWorldId: null });
    assert.equal((await rowOf('publicLinkCodes', `portal_${id('keep2')}`))?.worldId, 'north');
    assert.equal(((await (await link('book-1', 'GET', id('keep2'))).json()) as { worldId?: string }).worldId, 'north');

    await party('keep3', { portalToken: own });
    await party('dup3', { portalToken: code(), portalWorldId: 'north' });
    await merge('keep3', 'dup3');
    assert.deepEqual([(await view(own)).status, (await rowOf('customers', id('keep3')))?.portalWorldId ?? null], [200, null], 'its own link, not narrowed');
  });

  test('a viewer\'s PDF of an invoice carries no pay link', async () => {
    const pdf = async (uid: string) => {
      const res = await fetch(`${base}/pdf/invoice/${id('later')}?workspaceId=${ws}&preview=1`, { headers: { 'x-test-uid': uid } });
      assert.equal(res.status, 200, uid);
      return pdfText(Buffer.from(await res.arrayBuffer()));
    };
    assert.match(await pdf('book-1'), /Scan to view and pay/);
    assert.doesNotMatch(await pdf('view-1'), /Scan to view and pay/);
  });

  test('one old code on two invoices stays with the one it opens; the other gets its own', async () => {
    const shared = `pay_${crypto.randomBytes(32).toString('hex')}`;
    await db.collection('customers').doc(id('twins')).set({ workspaceId: ws, name: 'Twins' });
    for (const name of ['twinA', 'twinB']) await invoice(name, { customerId: id('twins'), number: name, date: '2026-10-01', status: 'sent', amountCents: 100, paymentToken: shared });
    const { ensurePayCode } = await import('../server/services/publicLinkCodes');
    const other = await ensurePayCode(db, id('twinB'), ws);
    assert.notEqual(other, shared);
    assert.equal(await ensurePayCode(db, id('twinA'), ws), shared);
    assert.equal(await ensurePayCode(db, id('twinB'), ws), other);
    assert.deepEqual([await invoicePage(shared), await invoicePage(other)], [200, 200]);
  });

  test('a restored backup from before the move keeps sent links and revives none', async () => {
    const { adoptRestoredCodes } = await import('../server/services/publicLinkCodes');
    const [sent, off] = [`pay_${crypto.randomBytes(32).toString('hex')}`, `cp_${crypto.randomBytes(24).toString('hex')}`];
    await db.collection('publicLinkCodes').doc(`portal_${id('gone')}`).set({ workspaceId: ws, kind: 'customer', recordId: id('gone'), revokedAt: 'x' });
    const records = [
      { coll: 'invoices', id: id('restored'), data: { workspaceId: ws, paymentToken: sent } as Record<string, unknown> },
      { coll: 'customers', id: id('gone'), data: { workspaceId: ws, portalToken: off } as Record<string, unknown> },
    ];
    const before = structuredClone(records);
    // a serialization retry runs the callback again over the same records, after the first attempt is rolled back
    await assert.rejects(db.runTransaction(async t => { await adoptRestoredCodes(db, t, ws, records); throw new Error('rolled back'); }), /rolled back/);
    const written = await db.runTransaction(t => adoptRestoredCodes(db, t, ws, records));
    assert.deepEqual(records, before, 'the records given are not changed');
    assert.deepEqual([...written.values()], [{ workspaceId: ws }, { workspaceId: ws }]);
    assert.equal((await rowOf('publicLinkCodes', `pay_${id('restored')}`))?.code, sent);
    assert.equal((await rowOf('publicLinkCodes', `portal_${id('gone')}`))?.code, undefined);
  });

  test('a read-only API key and an outside assistant download the PDF without the pay link', async () => {
    const get = async (headers: Record<string, string>) => pdfText(Buffer.from(await (await fetch(`${base}/pdf/invoice/${id('later')}?workspaceId=${ws}&preview=1`, { headers: { 'x-test-uid': 'owner-1', ...headers } })).arrayBuffer()));
    assert.match(await get({}), /Scan to view and pay/);
    assert.doesNotMatch(await get({ 'x-test-api-key': ws }), /Scan to view and pay/);
  });

  test('the move takes sent codes off the rows and keeps every link', async () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261222233000_move_public_link_codes.sql', import.meta.url), 'utf8');
    const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');
    const [sentPay, sentPortal, newer, stale] = [`pay_${hex(32)}`, `cp_${hex(24)}`, `pay_${hex(32)}`, `pay_${hex(32)}`];
    await db.collection('customers').doc(id('mover')).set({ workspaceId: ws, name: 'Mover', portalToken: sentPortal });
    await invoice('sent', { customerId: id('mover'), number: 'INV-11', status: 'sent', amountCents: 100, paymentToken: sentPay });
    // this one already has a newer code in the table: the table's stays
    await invoice('both', { customerId: id('mover'), number: 'INV-12', status: 'sent', amountCents: 100, paymentToken: stale });
    await db.collection('publicLinkCodes').doc(`pay_${id('both')}`).set({ workspaceId: ws, kind: 'invoice', recordId: id('both'), code: newer });
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query(sql);
      const codes = await client.query(`select id, data->>'code' as code from public."publicLinkCodes" where id = any($1) order by id`,
        [[`pay_${id('sent')}`, `pay_${id('both')}`, `portal_${id('mover')}`]]);
      assert.deepEqual(codes.rows.map(r => r.code).sort(), [newer, sentPay, sentPortal].sort());
      const left = await client.query(`select id from public.invoices where workspace_id = $1 and data ? 'paymentToken' union all select id from public.customers where workspace_id = $1 and data->>'portalToken' is not null`, [ws]);
      assert.deepEqual(left.rows, [], 'no code is left on a row members read');
    } finally {
      await client.query('rollback');
      client.release();
    }
    await db.collection('publicLinkCodes').doc(`pay_${id('both')}`).delete();
  });

  test('a code left by a record of another workspace under the same id opens nothing', async () => {
    const code = `pay_${crypto.randomBytes(32).toString('hex')}`;
    await db.collection('publicLinkCodes').doc(`pay_${id('reused')}`).set({ workspaceId: `${ws}_gone`, kind: 'invoice', recordId: id('reused'), code });
    await invoice('reused', { number: 'INV-10', date: '2026-10-01', status: 'sent', amountCents: 100 });
    assert.equal(await invoicePage(code), 404);
    await db.collection('publicLinkCodes').doc(`pay_${id('reused')}`).delete();
  });
});
