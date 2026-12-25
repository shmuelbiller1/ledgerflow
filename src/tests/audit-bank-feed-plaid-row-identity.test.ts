/**
 * Review #1062 on the bank-feed slice: a posted Plaid row needs a real calendar date and its Plaid account.
 *  - 2026-02-30 has the YYYY-MM-DD shape but is not a day; it used to be stored as a bank line.
 *  - A row with no account_id used to count as the connection's own account and get its ledger account.
 * Either now fails the sync before anything is written, and the cursor stays for the corrected rows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { auditDbUrl, auditDbValid } from './helpers/auditTestApp';
import { plaidCalendarDate, plaidRowsAsBankLines, unusablePostedPlaidRows } from '../server/services/plaidIngest';

const good = { transaction_id: 't1', account_id: 'plaid-chk', date: '2026-02-28', name: 'Ok', amount: 5 };

test('a real calendar day only, and the Plaid account is required', () => {
  assert.deepEqual(['2026-02-28', '2028-02-29', '2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-2-3'].map(plaidCalendarDate),
    ['2026-02-28', '2028-02-29', '', '', '', '', '', '']);
  assert.equal(unusablePostedPlaidRows([good]), 0);
  assert.equal(unusablePostedPlaidRows([{ ...good, date: '2026-02-30' }]), 1, 'not a day');
  assert.equal(unusablePostedPlaidRows([{ ...good, account_id: undefined }]), 1, 'no account identity');
  assert.equal(unusablePostedPlaidRows([{ ...good, account_id: '' }]), 1);
  assert.equal(unusablePostedPlaidRows([{ ...good, account_id: undefined, pending: true }]), 0, 'a pending authorisation is left out, not counted');

  const tied = { id: 'b1', accountId: 'acc-checking', plaidAccountId: 'plaid-chk', workspaceCurrency: 'USD' };
  assert.deepEqual(plaidRowsAsBankLines([good, { ...good, transaction_id: 't2', date: '2026-02-30' }, { ...good, transaction_id: 't3', account_id: undefined }], tied, 'ws')
    .map(l => [l.importIdentity, l.accountId]), [['plaid:t1', 'acc-checking']], 'neither bad row becomes a line, so neither gets the ledger account');
  // two Plaid accounts and none saved: no identity to match, so no row is taken as the connection's own
  const untied = { id: 'b1', accountId: 'acc-checking', workspaceCurrency: 'USD' };
  assert.deepEqual(plaidRowsAsBankLines([good, { ...good, transaction_id: 't4', account_id: 'plaid-sav' }], untied, 'ws').map(l => l.accountId), [undefined, undefined]);
});

for (const [label, bad] of [['an impossible date', { date: '2026-02-30' }], ['no Plaid account', { account_id: undefined }]] as const) {
  test(`${label}: the sync fails, nothing is stored and the cursor stays`, { skip: !auditDbValid && 'dedicated local audit database required' }, async () => {
    process.env.DATABASE_URL = auditDbUrl;
    const { getDb } = await import('../server/db/firestore');
    const { syncOneBank, setPlaidClientForTests } = await import('../server/routes/plaidRoutes');
    const { SecurityService } = await import('../services/securityService');
    const { PLAID_MALFORMED_ROWS } = await import('../server/services/plaidIngest');
    const db = getDb();
    const ws = `ws_audit_plaidrow_${crypto.randomBytes(5).toString('hex')}`;
    const bankId = `${ws}_bank`;
    let fixed = false;
    try {
      await db.collection('workspaces').doc(ws).set({ uid: 'owner-audit', name: 'Synthetic only', currency: 'USD', members: ['owner-audit'], rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } } });
      await db.collection('banks').doc(bankId).set({ workspaceId: ws, uid: 'owner-audit', institutionName: 'Fake Bank', status: 'active', accountId: 'acc-checking', plaidAccountId: 'plaid-chk', access_token: SecurityService.encryptSensitiveField('fake-token'), syncCursor: 'before' });
      setPlaidClientForTests({
        linkTokenCreate: (async () => ({ data: { link_token: 'fake' } })) as never,
        itemPublicTokenExchange: (async () => ({ data: { access_token: 'fake', item_id: 'fake' } })) as never,
        transactionsGet: (async () => ({ data: { transactions: [] } })) as never,
        transactionsSync: (async ({ cursor }: { cursor?: string }) => ({ data: {
          added: cursor === 'before' ? [good, { ...good, transaction_id: 't2', ...(fixed ? {} : bad) }] : [],
          modified: [], removed: [], next_cursor: 'after', has_more: false,
        } })) as never,
      });
      const ref = db.collection('banks').doc(bankId);
      const ctx = { workspaceId: ws, uid: 'owner-audit', workspaceCurrency: 'USD' };
      const lines = async () => (await db.collection('bankLines').where('workspaceId', '==', ws).get()).docs.map(d => d.data());

      assert.deepEqual(await syncOneBank(db, await ref.get(), ctx), { kind: 'failed', institutionName: 'Fake Bank', error: PLAID_MALFORMED_ROWS });
      assert.equal((await ref.get()).data()?.syncCursor, 'before');
      assert.equal((await lines()).length, 0);

      fixed = true;
      assert.equal((await syncOneBank(db, await ref.get(), ctx)).kind, 'ok');
      assert.equal((await ref.get()).data()?.syncCursor, 'after');
      assert.deepEqual((await lines()).map(l => [l.importIdentity, l.accountId]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        [['plaid:t1', 'acc-checking'], ['plaid:t2', 'acc-checking']]);
    } finally {
      setPlaidClientForTests(null as never);
      for (const table of ['bankLines', 'banks', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
  });
}
