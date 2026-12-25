/**
 * Audit bank-feed slice (22 Nov 2026, PR #1002), as an acceptance test. A Plaid page with two posted
 * rows, one with no date, used to store one line, move the cursor from `before` to `after` and log
 * "ok / 2", so the malformed row was skipped for good. Now the sync fails before writing anything: no
 * line is stored, the cursor stays `before`, the log names the problem, and the next sync asks Plaid
 * for the same rows again. Fake provider on isolated Postgres; no real bank is called.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { auditDbUrl, auditDbValid } from './helpers/auditTestApp';

test('a malformed posted row fails the sync and keeps the cursor', { skip: !auditDbValid && 'dedicated local audit database required' }, async () => {
  process.env.DATABASE_URL = auditDbUrl;
  const { getDb } = await import('../server/db/firestore');
  const { syncOneBank, setPlaidClientForTests } = await import('../server/routes/plaidRoutes');
  const { SecurityService } = await import('../services/securityService');
  const { PLAID_MALFORMED_ROWS } = await import('../server/services/plaidIngest');
  const db = getDb();
  const ws = `ws_audit_bankrow_${crypto.randomBytes(5).toString('hex')}`;
  const bankId = `${ws}_bank`;
  const cursors: Array<string | undefined> = [];
  let fixed = false;
  try {
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-audit', name: 'Synthetic only', currency: 'USD', members: ['owner-audit'], rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } } });
    await db.collection('banks').doc(bankId).set({ workspaceId: ws, uid: 'owner-audit', institutionName: 'Fake Bank', status: 'active', access_token: SecurityService.encryptSensitiveField('fake-token'), syncCursor: 'before' });
    setPlaidClientForTests({
      linkTokenCreate: (async () => ({ data: { link_token: 'fake' } })) as never,
      itemPublicTokenExchange: (async () => ({ data: { access_token: 'fake', item_id: 'fake' } })) as never,
      transactionsGet: (async () => ({ data: { transactions: [] } })) as never,
      transactionsSync: (async ({ cursor }: { cursor?: string }) => {
        cursors.push(cursor);
        const added = cursor === 'before' ? [
          { account_id: 'plaid-chk', transaction_id: 'valid-1', date: '2026-11-01', name: 'Valid', amount: 100, pending: false },
          { account_id: 'plaid-chk', transaction_id: 'second', ...(fixed ? { date: '2026-11-02' } : {}), name: 'Second', amount: 45, pending: false },
          { account_id: 'plaid-chk', transaction_id: 'auth-1', name: 'Pending authorisation', amount: 9, pending: true },
        ] : [];
        return { data: { added, modified: [], removed: [], next_cursor: 'after', has_more: false } };
      }) as never,
    });
    const ref = db.collection('banks').doc(bankId);
    const ctx = { workspaceId: ws, uid: 'owner-audit', workspaceCurrency: 'USD' };
    const lines = async () => (await db.collection('bankLines').where('workspaceId', '==', ws).get()).docs.map(d => d.data());

    const first = await syncOneBank(db, await ref.get(), ctx);
    assert.deepEqual(first, { kind: 'failed', institutionName: 'Fake Bank', error: PLAID_MALFORMED_ROWS });
    const bank = (await ref.get()).data()!;
    assert.equal(bank.syncCursor, 'before', 'the cursor does not move past the malformed row');
    assert.equal(bank.status, 'error');
    const log = bank.syncLog as Array<{ result: string; error?: string; lines?: number }>;
    assert.deepEqual([log[0].result, log[0].error, log[0].lines], ['error', PLAID_MALFORMED_ROWS, 1], 'the newest log entry names one unusable row');
    assert.equal((await lines()).length, 0, 'nothing is stored from a page with an unusable row');

    // the provider sends the row complete next time; the same cursor brings both rows in
    fixed = true;
    const second = await syncOneBank(db, await ref.get(), ctx);
    assert.equal(second.kind, 'ok');
    assert.deepEqual(cursors, ['before', 'before'], 'the retry starts from the kept cursor');
    assert.equal((await ref.get()).data()?.syncCursor, 'after');
    assert.deepEqual((await lines()).map(l => l.importIdentity).sort((a, b) => String(a).localeCompare(String(b))), ['plaid:second', 'plaid:valid-1'],
      'both posted rows are stored; the pending authorisation is still left out');
  } finally {
    for (const table of ['banks', 'bankLines', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
  }
});
