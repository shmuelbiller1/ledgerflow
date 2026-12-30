import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { vendorUploadAcceptCommand, vendorUploadRejectCommand } from '../server/commands/vendorUploads';
import { asPgBrowser, pgWorkspaceCommands } from './helpers/pgWriteBoundary';

/**
 * G-17 (#1207) step 3 on the real migrated Postgres: staff accept a vendor's upload as a draft bill or reject it
 * (docs/design/G-17-vendor-portal-upload.md §3; tests 8 and 9 of §5).
 */
describe('G-17 vendor upload decisions', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(5).toString('hex');
  const WS = `g17d_a_${suffix}`;
  const OTHER = `g17d_b_${suffix}`;
  const VENDOR = `${WS}_vendor`;
  let client: pg.Client;
  let commands: ReturnType<typeof pgWorkspaceCommands>;
  let n = 0;

  const row = async (table: string, id: string) =>
    (await client.query<{ data: Record<string, unknown> }>(`select data from public."${table}" where id = $1`, [id])).rows[0]?.data;
  const count = async (table: string, ws = WS) =>
    (await client.query<{ n: number }>(`select count(*)::int as n from public."${table}" where workspace_id = $1`, [ws])).rows[0].n;

  /** One pending upload with its inbox document, as the public route leaves it. */
  const upload = async (vendorId = VENDOR, ws = WS) => {
    n += 1;
    const id = `vu_${suffix}_${n}`;
    const documentId = `doc_${suffix}_${n}`;
    await client.query('insert into public.documents (id, data) values ($1, $2)', [documentId, {
      id: documentId, workspaceId: ws, uid: 'vendorlink:vpl_x', name: `bill-${n}.pdf`, fileUrl: 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK',
      mimeType: 'application/pdf', sizeBytes: 14, tags: ['inbox', 'vendor_portal'], source: 'vendor_portal', linkedCollection: 'vendors', linkedId: vendorId,
    }]);
    await client.query('insert into public."vendorUploads" (id, data) values ($1, $2)', [id, {
      id, workspaceId: ws, vendorId, linkId: 'vpl_x', status: 'pending', reference: `VU-${String(n).padStart(10, '0')}`, documentId,
      fileName: `bill-${n}.pdf`, sha256: `sha${n}`, size: 14, type: 'application/pdf',
      invoiceNumber: 'INV-77', amountText: '1.234,50', note: 'For March', receivedAt: new Date().toISOString(),
      decidedBy: null, decidedAt: null, reason: null, billId: null,
    }]);
    return { id, documentId };
  };

  before(async () => {
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    commands = pgWorkspaceCommands();
    await client.query('insert into public.workspaces (id, data) values ($1, $2), ($3, $4)', [
      WS, { uid: 'g17d-owner', name: 'G-17 decisions A', currency: 'JPY', timezone: 'Asia/Tokyo',
        members: ['g17d-owner', 'g17d-acct', 'g17d-book', 'g17d-view'],
        roles: { 'g17d-acct': 'accountant', 'g17d-book': 'bookkeeper', 'g17d-view': 'viewer' } },
      OTHER, { uid: 'g17d-other', name: 'G-17 decisions B', currency: 'EUR', members: ['g17d-other'] },
    ]);
    await client.query('insert into public.vendors (id, data) values ($1, $2)', [VENDOR, { workspaceId: WS, name: 'Paper Supplies Ltd' }]);
    await client.query('insert into public."chartAccounts" (id, data) values ($1, $2), ($3, $4), ($5, $6)', [
      `${WS}_cash`, { workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash', code: '1000' },
      `${WS}_ap`, { workspaceId: WS, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
      `${WS}_exp`, { workspaceId: WS, name: 'Office Supplies', type: 'expense', category: 'Expenses', code: '6000' },
    ]);
  });

  after(async () => {
    await commands?.close();
    if (!client) return;
    for (const ws of [WS, OTHER]) {
      for (const table of ['auditLogs', 'bills', 'transactions', 'documents', 'vendorUploads', 'outboxEvents', 'idempotencyKeys', 'vendors', 'chartAccounts']) {
        await client.query(`delete from public."${table}" where workspace_id = $1`, [ws]).catch(() => undefined);
      }
      await client.query('delete from public.workspaces where id = $1', [ws]);
    }
    await client.end();
  });

  test('8: accept makes a draft bill for the link\'s vendor in the books\' currency, amount 0, file linked, vendor text only as hints; nothing posts', async () => {
    const { id, documentId } = await upload();
    const ledger = await count('transactions');
    const outcome = await commands.run('g17d-book', WS, 'vendorupload.accept', { uploadId: id });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const { billId } = outcome.data as { billId: string };
    const bill = await row('bills', billId);
    assert.equal(bill.workspaceId, WS);
    assert.equal(bill.vendorId, VENDOR);
    assert.equal(bill.vendorName, 'Paper Supplies Ltd');
    assert.equal(bill.status, 'draft');
    assert.equal(bill.amountCents, 0, 'the vendor\'s "1.234,50" is never read as money');
    assert.equal(bill.currency, 'JPY', 'the books\' own currency, never a default');
    assert.match(String(bill.date), /^\d{4}-\d{2}-\d{2}$/);
    const hints = (bill.metadata as { vendorUpload: { uploadId: string; documentId: string; hints: Record<string, unknown> } }).vendorUpload;
    assert.equal(hints.uploadId, id);
    assert.equal(hints.documentId, documentId);
    assert.deepEqual(hints.hints, { invoiceNumber: 'INV-77', amountText: '1.234,50', note: 'For March' });
    assert.equal(await count('transactions'), ledger, 'a draft posts nothing');
    const decided = await row('vendorUploads', id);
    assert.equal(decided.status, 'accepted');
    assert.equal(decided.billId, billId);
    assert.equal(decided.decidedBy, 'g17d-book');
    const document = await row('documents', documentId);
    assert.equal(document.linkedCollection, 'bills');
    assert.equal(document.linkedId, billId);
    const audit = (await client.query<{ data: Record<string, unknown> }>(`select data from public."auditLogs" where workspace_id = $1`, [WS])).rows.map(r => r.data);
    assert.equal(audit.filter(a => a.action === 'VENDOR_UPLOAD_ACCEPTED').length, 1);
    assert.equal(audit.filter(a => a.action === 'BILL_CREATED' && a.entityId === billId).length, 1, 'the bill has its own audit line');
    const events = (await client.query<{ data: Record<string, unknown> }>(`select data from public."outboxEvents" where workspace_id = $1 and data->'envelope'->>'entityId' = $2`, [WS, billId])).rows.map(r => r.data);
    assert.deepEqual(events.map(e => e.type), ['bill.created'], 'webhook subscribers hear bill.created');
    // decided once: a second accept or a reject afterwards is a conflict, and makes no second bill
    const bills = await count('bills');
    for (const [name, input] of [['vendorupload.accept', { uploadId: id }], ['vendorupload.reject', { uploadId: id, reason: 'late' }]] as const) {
      const again = await commands.run('g17d-owner', WS, name, input);
      assert.equal(again.ok, false);
      assert.equal(again.status, 409, name);
    }
    assert.equal(await count('bills'), bills);
  });

  test('8: reject keeps the row with the reason, makes no bill, and marks the file for deletion in 30 days', async () => {
    const { id, documentId } = await upload();
    const bills = await count('bills');
    const empty = await commands.run('g17d-acct', WS, 'vendorupload.reject', { uploadId: id, reason: '   ' });
    assert.equal(empty.ok, false);
    assert.equal(empty.status, 400);
    const outcome = await commands.run('g17d-acct', WS, 'vendorupload.reject', { uploadId: id, reason: 'Not our invoice' });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const decided = await row('vendorUploads', id);
    assert.equal(decided.status, 'rejected');
    assert.equal(decided.reason, 'Not our invoice');
    assert.equal(decided.billId, null);
    assert.equal(await count('bills'), bills);
    const days = (Date.parse(String((await row('documents', documentId)).deleteAfter)) - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days < 30.1, `deleted after 30 days, not ${days}`);
    const accept = await commands.run('g17d-owner', WS, 'vendorupload.accept', { uploadId: id });
    assert.equal(accept.status, 409);
  });

  test('8: a rejected file someone then attaches to an entry or a bill is kept (no longer due for deletion)', async () => {
    // #912: accounting evidence can only be linked to a posted entry, so this fixture uses a posted entry.
    await client.query('insert into public.transactions (id, data) values ($1, $2)', [`tx_${suffix}`, {
      id: `tx_${suffix}`, workspaceId: WS, uid: 'g17d-owner', date: '2026-03-01', description: 'Office paper',
      currency: 'JPY', type: 'actual', status: 'completed', totalAmountCents: 1000,
      lines: [{ accountId: `${WS}_exp`, amountCents: 1000 }, { accountId: `${WS}_cash`, amountCents: -1000 }],
    }]);
    await client.query('insert into public.bills (id, data) values ($1, $2)', [`bill_${suffix}`, { workspaceId: WS, vendorId: VENDOR, date: '2026-03-01', status: 'draft', amountCents: 0 }]);
    for (const link of [{ linkedTransactionId: `tx_${suffix}` }, { linkedCollection: 'bills', linkedId: `bill_${suffix}` }]) {
      const { id, documentId } = await upload();
      const rejected = await commands.run('g17d-acct', WS, 'vendorupload.reject', { uploadId: id, reason: 'Wrong vendor' });
      assert.ok(rejected.ok, JSON.stringify(rejected));
      assert.ok((await row('documents', documentId)).deleteAfter, 'due for deletion after the rejection');
      const saved = await commands.run('g17d-owner', WS, 'document.save', { id: documentId, ...link });
      assert.ok(saved.ok, JSON.stringify(saved));
      assert.equal((await row('documents', documentId)).deleteAfter ?? null, null, JSON.stringify(link));
    }
  });

  test('8: both need a signed-in owner, accountant or bookkeeper; a viewer is refused and nothing changes', async () => {
    for (const command of [vendorUploadAcceptCommand, vendorUploadRejectCommand]) {
      assert.equal(command.peopleOnly, true, command.name);
      assert.deepEqual(command.roles, ['owner', 'accountant', 'bookkeeper'], command.name);
    }
    const { id } = await upload();
    const bills = await count('bills');
    for (const [name, input] of [['vendorupload.accept', { uploadId: id }], ['vendorupload.reject', { uploadId: id, reason: 'x' }]] as const) {
      const refused = await commands.run('g17d-view', WS, name, input);
      assert.equal(refused.ok, false);
      assert.equal(refused.code, 'ROLE_REQUIRED', name);
    }
    assert.equal((await row('vendorUploads', id)).status, 'pending');
    assert.equal(await count('bills'), bills);
  });

  test('9: staff of another workspace cannot see or decide this inbox', async () => {
    const { id } = await upload();
    // from their own workspace, A's upload is simply not there
    for (const [name, input] of [['vendorupload.accept', { uploadId: id }], ['vendorupload.reject', { uploadId: id, reason: 'x' }]] as const) {
      const fromB = await commands.run('g17d-other', OTHER, name, input);
      assert.equal(fromB.ok, false);
      assert.equal(fromB.status, 404, name);
      const intoA = await commands.run('g17d-other', WS, name, input);
      assert.equal(intoA.ok, false);
      assert.equal(intoA.code, 'NOT_A_MEMBER', name);
    }
    assert.equal((await row('vendorUploads', id)).status, 'pending');
    assert.equal(await count('bills', OTHER), 0);
    const read = (uid: string) => asPgBrowser(client, uid, async () =>
      (await client.query('select id from public."vendorUploads" where id = $1', [id])).rows.length);
    assert.equal(await read('g17d-view'), 1, 'members see their own inbox');
    assert.equal(await read('g17d-other'), 0, 'another workspace sees nothing');
  });

  test('accepting an upload whose vendor is gone is refused; it can still be rejected', async () => {
    const gone = `${WS}_vendor_gone`;
    const { id } = await upload(gone);
    const accept = await commands.run('g17d-owner', WS, 'vendorupload.accept', { uploadId: id });
    assert.equal(accept.ok, false);
    assert.equal(accept.status, 409);
    const reject = await commands.run('g17d-owner', WS, 'vendorupload.reject', { uploadId: id, reason: 'Vendor removed' });
    assert.ok(reject.ok, JSON.stringify(reject));
  });

  test('two people accepting the same upload at once make one bill; the other is refused', async () => {
    const { id } = await upload();
    const bills = await count('bills');
    const outcomes = await Promise.all([
      commands.run('g17d-owner', WS, 'vendorupload.accept', { uploadId: id }),
      commands.run('g17d-acct', WS, 'vendorupload.accept', { uploadId: id }),
      commands.run('g17d-book', WS, 'vendorupload.reject', { uploadId: id, reason: 'duplicate' }),
    ]);
    assert.equal(outcomes.filter(o => o.ok).length, 1, JSON.stringify(outcomes.map(o => [o.ok, o.status])));
    for (const o of outcomes.filter(o => !o.ok)) assert.equal(o.status, 409);
    const decided = await row('vendorUploads', id);
    assert.equal(await count('bills'), bills + (decided.status === 'accepted' ? 1 : 0));
  });

  test('a workspace with no currency gets a draft with no currency, never a default', async () => {
    await client.query(`update public.workspaces set data = data - 'currency' where id = $1`, [WS]);
    try {
      const { id } = await upload();
      const outcome = await commands.run('g17d-owner', WS, 'vendorupload.accept', { uploadId: id });
      if (outcome.ok) {
        const bill = await row('bills', (outcome.data as { billId: string }).billId);
        assert.equal(bill.currency, undefined);
      } else {
        assert.notEqual(outcome.status, 500, JSON.stringify(outcome));
      }
    } finally {
      await client.query(`update public.workspaces set data = jsonb_set(data, '{currency}', '"JPY"') where id = $1`, [WS]);
    }
  });

  test('a blocked vendor\'s upload cannot be accepted', async () => {
    const blocked = `${WS}_vendor_blocked`;
    await client.query('insert into public.vendors (id, data) values ($1, $2)', [blocked, { workspaceId: WS, name: 'Blocked Co', status: 'blocked' }]);
    const { id } = await upload(blocked);
    const accept = await commands.run('g17d-owner', WS, 'vendorupload.accept', { uploadId: id });
    assert.equal(accept.status, 409);
  });
});
