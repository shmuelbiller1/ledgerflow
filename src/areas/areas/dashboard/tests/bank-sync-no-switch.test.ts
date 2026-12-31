/**
 * #1978: bank syncing runs with no rollout switch on the books. A workspace row with no
 * `rolloutControls` field syncs its bank through `syncOneBank` and stores the rows as before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDb } from './helpers/commandTestUtils';
import { SecurityService } from '../services/securityService';

test('bank syncing runs with no rollout switch on the books', async () => {
  const db = new MemoryDb();
  const ws = 'ws_no_switch';
  const bankId = 'bank_no_switch';
  db.seed(`workspaces/${ws}`, { uid: 'owner-1', members: ['owner-1'], currency: 'USD', name: 'No switch' });
  db.seed(`banks/${bankId}`, {
    workspaceId: ws, institutionName: 'Fake Bank', status: 'active', accountId: 'acc-checking',
    access_token: SecurityService.encryptSensitiveField('fake-token'),
  });

  const { syncOneBank, setPlaidClientForTests } = await import('../server/routes/plaidRoutes');
  setPlaidClientForTests({
    transactionsSync: async () => ({
      data: {
        added: [{ account_id: 'plaid-chk', transaction_id: 'tx-coffee', date: '2026-12-01', name: 'Coffee', amount: 4.5 }],
        modified: [], removed: [], next_cursor: 'c1', has_more: false,
      },
    }),
  } as never);
  try {
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.rolloutControls, undefined, 'the books have no rollout switch');
    const snap = await db.collection('banks').doc(bankId).get();
    const out = await syncOneBank(
      db as never,
      { id: bankId, ref: snap.ref as never, data: () => snap.data() },
      { workspaceId: ws, uid: 'owner-1', workspaceCurrency: 'USD' },
    );
    assert.equal(out.kind, 'ok');
    const lines = (await db.collection('bankLines').where('workspaceId', '==', ws).get()).docs.map(d => d.data() as Record<string, unknown>);
    assert.deepEqual(lines.map(l => [l.description, l.amountCents, l.status]), [['Coffee', -450, 'pending']]);
    assert.equal((await db.collection('banks').doc(bankId).get()).data()?.syncCursor, 'c1');
  } finally {
    setPlaidClientForTests(null as never);
  }
});
