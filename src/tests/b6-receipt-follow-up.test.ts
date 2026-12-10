import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { receiptBillLinkage } from '../lib/receiptBillLinkage';
import { loadReceiptFollowUp, RECEIPT_FOLLOW_UP_COLLECTION_CAP } from '../server/services/receiptFollowUpService';
import { startOwnerApp, signTestJwt } from './helpers/liveApiServer';

function fakeDb(rowsByCollection: Record<string, Array<{ id: string; data: Record<string, unknown> }>>, attachments: unknown[], truncatedCollections: string[] = []) {
  const calls: Array<{ collection: string; workspaceId?: string; limit?: number }> = [];
  const db = {
    tableSource(collectionName: string) { return `public.${collectionName}`; },
    collection(collectionName: string) {
      const call: { collection: string; workspaceId?: string; limit?: number } = { collection: collectionName };
      calls.push(call);
      const query: Record<string, (...args: unknown[]) => unknown> = {};
      query.where = (field: unknown, _op: unknown, value: unknown) => { if (field === 'workspaceId') call.workspaceId = String(value); return query; };
      query.orderBy = () => query;
      query.limit = (value: unknown) => { call.limit = Number(value); return query; };
      query.get = async () => {
        const selected = (rowsByCollection[collectionName] || []).filter(row => row.data.workspaceId === call.workspaceId);
        const limited = selected.slice(0, call.limit);
        return { size: truncatedCollections.includes(collectionName) ? RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1 : limited.length,
          docs: limited.map(row => ({ id: row.id, data: () => row.data })) };
      };
      return query;
    },
    async readRows(sql: string, params: unknown[]) {
      assert.match(sql, /public\.documents/);
      assert.doesNotMatch(sql, /select\s+\*/i);
      assert.equal(params[0], 'book-A');
      assert.equal(params[1], RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1);
      return attachments as never[];
    },
  };
  return { db: db as unknown as Firestore, calls };
}

const fixedNow = new Date('2026-12-09T12:00:00.000Z');
const billRow = (id: string, number = id) => ({ id, data: {
  id, workspaceId: 'book-A', uid: 'owner-A', vendorId: 'vendor-A', vendorName: 'Paper Co', number,
  amountCents: 100_000, currency: 'USD', date: '2026-11-01', status: 'partially_paid', kind: 'bill',
} });
const allocation = (billId: string, paymentId: string) => ({ id: `alloc-${paymentId}`, data: {
  id: `alloc-${paymentId}`, workspaceId: 'book-A', documentId: billId, documentType: 'bill', kind: 'payment',
  sourceType: 'payment', sourceId: paymentId, amountCents: 40_000, date: '2026-11-02', transactionId: `tx-${paymentId}`,
} });
const payment = (id: string) => ({ id, data: { id, workspaceId: 'book-A', status: 'completed', transactionId: `tx-${id}` } });
const bankLine = (id: string, status: string, matchedTransactionId?: string) => ({ id, data: {
  id, workspaceId: 'book-A', status, ...(matchedTransactionId ? { matchedTransactionId } : {}),
} });
const attachment = (id: string, billId: string, createdAt: string, fileName = `${id}.jpg`) => ({
  id, linkedId: billId, fileName, createdAt,
});

test('B-6 receipt follow-up selects only aged unmatched bill receipts and sorts oldest first', async () => {
  const data = fakeDb({
    bills: [billRow('bill-old', 'V-1'), billRow('bill-matched', 'V-2'), billRow('bill-unpaid', 'V-3')],
    paymentAllocations: [allocation('bill-old', 'pay-old'), allocation('bill-matched', 'pay-matched')],
    payments: [payment('pay-old'), payment('pay-matched')],
    bankLines: [bankLine('line-matched', 'matched', 'tx-pay-matched')],
  }, [
    attachment('file-new', 'bill-old', '2026-12-01T12:00:00.000Z'),
    attachment('file-young', 'bill-old', '2026-11-27T12:00:00.000Z'),
    attachment('file-old', 'bill-old', '2026-11-15T12:00:00.000Z', 'Old invoice receipt.pdf'),
    attachment('file-exact-cutoff', 'bill-old', '2026-11-25T12:00:00.000Z'),
    attachment('file-one-ms-younger', 'bill-old', '2026-11-25T12:00:00.001Z'),
    attachment('file-confirmed', 'bill-matched', '2026-11-01T12:00:00.000Z'),
    attachment('file-no-payment', 'bill-unpaid', '2026-10-01T12:00:00.000Z'),
  ]);
  const result = await loadReceiptFollowUp(data.db, 'book-A', fixedNow);
  assert.deepEqual(result.rows.map(row => [row.attachmentId, row.billId, row.bankStatus]), [
    ['file-old', 'bill-old', 'unmatched'],
    ['file-exact-cutoff', 'bill-old', 'unmatched'],
  ], 'the 14-day boundary is inclusive, but a receipt even 1 ms younger is excluded');
  assert.equal(result.rows[0].ageDays, 24);
  assert.equal(result.rows[1].ageDays, 14);
  assert.equal(result.rows[0].billNumber, 'V-1');
  assert.equal(result.rows[0].amountCents, 100_000);
  assert.equal(result.truncated, false);
  assert.ok(Object.values(result.complete).every(Boolean));
  assert.deepEqual(data.calls.map(call => [call.collection, call.workspaceId, call.limit]), [
    ['bills', 'book-A', RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1],
    ['paymentAllocations', 'book-A', RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1],
    ['payments', 'book-A', RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1],
    ['bankLines', 'book-A', RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1],
  ]);
});

test('B-6 receipt follow-up never labels an absent bill as confirmed unmatched', async () => {
  const data = fakeDb({
    bills: [], paymentAllocations: [], payments: [], bankLines: [],
  }, [attachment('file-orphan', 'bill-not-loaded', '2026-11-01T12:00:00.000Z')], ['bills']);
  const result = await loadReceiptFollowUp(data.db, 'book-A', fixedNow);
  assert.equal(result.rows[0].bankStatus, 'not-checked');
  assert.equal(result.rows[0].vendorName, 'Vendor unavailable');
});

describe('B-6 receipt follow-up (real database and authenticated API)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const workspaceId = `b6_followup_${crypto.randomBytes(5).toString('hex')}`;
  const foreignWorkspaceId = `b6_foreign_${crypto.randomBytes(5).toString('hex')}`;
  const viewerUid = crypto.randomUUID();
  const strangerUid = crypto.randomUUID();
  let context: Awaited<ReturnType<typeof startOwnerApp>>;
  let db: Firestore;
  let viewerToken = '';
  let strangerToken = '';

  before(async () => {
    context = await startOwnerApp('b6-receipt-follow-up', workspaceId, { members: [], roles: {} });
    db = context.db;
    await db.collection('workspaces').doc(workspaceId).set({
      uid: context.owner, name: 'B-6 receipt follow-up', currency: 'USD',
      members: [context.owner, viewerUid], roles: { [viewerUid]: 'viewer' },
    });
    await db.collection('workspaces').doc(foreignWorkspaceId).set({
      uid: strangerUid, name: 'B-6 other workspace', currency: 'USD',
      members: [strangerUid], roles: { [strangerUid]: 'owner' },
    });
    // Authentication derives verified-email status from auth.users, not the JWT's user_metadata claim.
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb), ($3::uuid, $4, now(), '{}'::jsonb)`,
      [viewerUid, `${viewerUid}@example.test`, strangerUid, `${strangerUid}@example.test`],
    );
    viewerToken = await signTestJwt({ uid: viewerUid, email: `${viewerUid}@example.test`, aal: 'aal1', userMetadata: { email_verified: true } });
    strangerToken = await signTestJwt({ uid: strangerUid, email: `${strangerUid}@example.test`, aal: 'aal1', userMetadata: { email_verified: true } });

    const createdAt = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    await db.collection('bills').doc(`${workspaceId}_bill`).set({
      workspaceId, uid: context.owner, vendorId: `${workspaceId}_vendor`, vendorName: 'Real DB Paper',
      number: 'DB-1', amountCents: 100_000, currency: 'USD', date: createdAt.slice(0, 10), status: 'partially_paid', kind: 'bill',
    });
    await db.collection('paymentAllocations').doc(`${workspaceId}_allocation`).set({
      workspaceId, documentId: `${workspaceId}_bill`, documentType: 'bill', kind: 'payment', sourceType: 'payment',
      sourceId: `${workspaceId}_payment`, amountCents: 40_000, date: createdAt.slice(0, 10), transactionId: `${workspaceId}_transaction`,
    });
    await db.collection('payments').doc(`${workspaceId}_payment`).set({ workspaceId, status: 'completed' });
    await db.collection('documents').doc(`${workspaceId}_receipt`).set({
      workspaceId, uid: context.owner, name: 'db-receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0=',
      mimeType: 'application/pdf', createdAt, linkedCollection: 'bills', linkedId: `${workspaceId}_bill`,
    });
  });

  after(async () => {
    if (!context) return;
    for (const table of ['documents', 'paymentAllocations', 'payments', 'bills']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]);
    }
    await db.collection('workspaces').doc(foreignWorkspaceId).delete();
    await db.pool.query('delete from public.users where id = any($1::text[])', [[viewerUid, strangerUid]]);
    await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[viewerUid, strangerUid]]);
    await context.stop();
  });

  test('viewer can read the server-projected receipt; foreign-workspace members and signed-out callers are refused', async () => {
    const path = `/api/v1/workspaces/${workspaceId}/receipt-follow-up`;
    const call = async (token?: string) => fetch(`${context.base}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    assert.equal((await call()).status, 401, 'signed-out callers receive no receipt information');
    assert.equal((await call(strangerToken)).status, 403, 'a different workspace member receives no receipt information');

    const response = await call(viewerToken);
    const body = await response.json() as { status: string; data?: ReceiptFollowUpResultLike };
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.status, 'success');
    const sourceRecords = await Promise.all(['documents', 'bills', 'paymentAllocations', 'payments', 'bankLines'].map(async collectionName => {
      const snapshot = await db.collection(collectionName).where('workspaceId', '==', workspaceId).get();
      const rows: Array<Record<string, unknown>> = snapshot.docs.map(row => ({
        ...(row.data() as Record<string, unknown>), id: row.id,
      }));
      return { collectionName, rows };
    }));
    const source = (collectionName: string) => sourceRecords.find(item => item.collectionName === collectionName)?.rows || [];
    const serviceProjection = await loadReceiptFollowUp(db, workspaceId);
    const attachmentProjection = await db.readRows<{
      id: string; linkedId: string | null; fileName: string | null; createdAt: string | null;
    }>(`select id, data->>'linkedId' as "linkedId", data->>'name' as "fileName", data->>'createdAt' as "createdAt"
         from ${db.tableSource('documents')}
        where workspace_id = $1
          and data->>'linkedCollection' = 'bills'
          and nullif(data->>'fileUrl', '') is not null
        order by (data->>'createdAt') asc nulls first, id asc
        limit $2`, [workspaceId, RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1]);
    const linkage = receiptBillLinkage({
      bills: source('bills') as never,
      receipts: source('documents') as never,
      allocations: source('paymentAllocations') as never,
      payments: source('payments') as never,
      bankLines: source('bankLines') as never,
      complete: { receipts: true, allocations: true, bankLines: true },
      asOf: body.data?.asOf?.slice(0, 10) || new Date().toISOString().slice(0, 10),
    });
    const sources = sourceRecords.map(({ collectionName, rows }) => ({
      collectionName,
      rows: rows.map(data => Object.fromEntries(['id', 'workspaceId', 'linkedCollection', 'linkedId', 'createdAt', 'fileUrl', 'status', 'kind',
        'date', 'amountCents', 'documentId', 'documentType', 'sourceType', 'sourceId', 'paymentId', 'transactionId']
        .filter(key => key !== 'fileUrl' || Boolean(data[key]))
        .filter(key => data[key] !== undefined)
        .map(key => [key, key === 'fileUrl' ? '[present]' : data[key]]))),
    }));
    const chains = linkage.chains.map(chain => ({
      billId: chain.billId, moneyStatus: chain.money.status, settlements: chain.money.settlements,
      paymentIds: chain.money.paymentIds, bankStatus: chain.bank.status,
    }));
    assert.equal(body.data?.rows.length, 1, JSON.stringify({ body, serviceProjection, sources, attachmentProjection, chains }));
    assert.equal(body.data?.rows[0].attachmentId, `${workspaceId}_receipt`);
    assert.equal(body.data?.rows[0].bankStatus, 'unmatched');
    assert.equal(body.data?.rows[0].amountCents, 100_000);
    assert.equal(JSON.stringify(body).includes('fileUrl'), false, 'the metadata response never includes file bytes or URLs');
  });
});

interface ReceiptFollowUpResultLike {
  rows: Array<{ attachmentId: string; bankStatus: string; amountCents: number | null }>;
  asOf?: string;
}
