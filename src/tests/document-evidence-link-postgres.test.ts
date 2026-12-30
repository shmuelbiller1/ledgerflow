/**
 * Evidence-link posting against real migrated PostgreSQL through POST /api/v1/transactions:
 * the entry and its document link commit in one write, and a refused link leaves neither a
 * posted entry nor a partial link behind.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTransactionRoutes, type TransactionRoutes } from './helpers/pgLedgerFixture';

describe('evidence link is written with the posted entry (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `evlink_${crypto.randomBytes(5).toString('hex')}`;
  const OTHER = `evlink_other_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'evlink-owner';
  const DOC = `${WS}_receipt`;
  const DOC_OTHER = `${WS}_foreign`;
  const DOC_LINKED = `${WS}_already_linked`;
  let routes: TransactionRoutes;

  const entry = (id: string) => ({
    id, workspaceId: WS, date: '2026-12-10', description: 'Receipt Co', currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 3000, lines: [{ accountId: `${WS}_supplies`, amountCents: 3000 }, { accountId: `${WS}_bank`, amountCents: -3000 }],
    metadata: { vaultDocId: DOC },
  });
  const document = (id: string, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, uid: OWNER, name: 'receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=',
    mimeType: 'application/pdf', sizeBytes: 20, tags: ['Receipt'], ...extra,
  });

  before(async () => {
    routes = await startTransactionRoutes(WS, OWNER, 'Evidence link routes');
    for (const [id, data] of [
      [DOC, document(DOC)],
      [DOC_OTHER, { ...document(DOC_OTHER), workspaceId: OTHER }],
      [DOC_LINKED, document(DOC_LINKED, { linkedTransactionId: 'tx-prior' })],
    ] as const) {
      await routes.db.collection('documents').doc(id).set(data);
    }
  });
  after(async () => {
    if (!routes) return;
    for (const id of [DOC, DOC_OTHER, DOC_LINKED]) await routes.db.collection('documents').doc(id).delete();
    await routes.close();
  });

  test('a posted entry and its document link commit together', async () => {
    const id = `${WS}_posted`;
    const res = await routes.post('/api/v1/transactions', { workspaceId: WS, transaction: entry(id), documentId: DOC });
    assert.ok(res.status < 300, JSON.stringify(res.body));
    const tx = await routes.stored(id);
    assert.equal(tx?.id, id);
    const doc = (await routes.db.collection('documents').doc(DOC).get()).data();
    assert.equal(doc?.linkedTransactionId, id);
    assert.deepEqual(doc?.tags, ['Receipt'], 'plain upload metadata stays intact');
  });

  test('a refused link leaves the ledger and document unchanged (no orphan entry)', async () => {
    for (const [label, docId] of [['missing', `${WS}_missing`], ['foreign', DOC_OTHER], ['already linked', DOC_LINKED]] as const) {
      const id = `${WS}_refused_${label.replace(/\s/g, '_')}`;
      const res = await routes.post('/api/v1/transactions', { workspaceId: WS, transaction: entry(id), documentId: docId });
      assert.ok(res.status >= 400 && res.status < 500, `${label}: ${JSON.stringify(res.body)}`);
      assert.equal(await routes.stored(id), undefined, `${label}: transaction is not stored`);
    }
    const linked = (await routes.db.collection('documents').doc(DOC_LINKED).get()).data();
    assert.equal(linked?.linkedTransactionId, 'tx-prior', 'an existing link is not overwritten');
    const original = (await routes.db.collection('documents').doc(DOC).get()).data();
    assert.equal(original?.linkedTransactionId, `${WS}_posted`, 'the positive link is unchanged');
  });
});
