import assert from 'node:assert/strict';
import test from 'node:test';
import { batchWrites } from '../server/services/ledgerBatchUpdate';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const id = 'labelled-entry';

function setup() {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD', members: [owner.uid], roles: { [owner.uid]: 'owner' } });
  for (const accountId of ['cash', 'expense']) db.seed(`chartAccounts/${accountId}`, { id: accountId, workspaceId, name: accountId, type: accountId === 'cash' ? 'asset' : 'expense' });
  db.seed(`transactions/${id}`, {
    id, workspaceId, uid: owner.uid, date: '2026-12-01', description: 'Settled expense', status: 'completed', type: 'actual',
    currency: 'USD', exchangeRate: 1, totalAmountCents: 500, isCleared: true,
    metadata: { invoiceId: 'source-invoice' },
    lines: [{ accountId: 'expense', amountCents: 500 }, { accountId: 'cash', amountCents: -500 }],
  });
  return db;
}

test('OPEN-149: settled source-document entries allow a dimensions-only bulk label change, not a financial edit', async () => {
  const db = setup();
  const lines = [
    { amountCents: 500, dimensions: { property: 'North' }, accountId: 'expense' },
    { amountCents: -500, accountId: 'cash' },
  ];
  const live = db as unknown as Firestore;
  assert.deepEqual(await batchWrites(live, { workspaceId, uid: owner.uid }, [{ id, data: { lines } }]), { updated: 1 });
  assert.deepEqual(db.read(`transactions/${id}`)?.lines, lines, 'the changed labels are persisted on the same entry');
  await assert.rejects(batchWrites(live, { workspaceId, uid: owner.uid }, [{ id, data: { lines } }]), /source document|locked|cleared|reconciled/i,
    'replaying identical lines is not a dimensions change and stays refused');

  const financial = [{ accountId: 'expense', amountCents: 501 }, { accountId: 'cash', amountCents: -501 }];
  await assert.rejects(batchWrites(live, { workspaceId, uid: owner.uid }, [{ id, data: { lines: financial } }]), /source document|locked|cleared|reconciled/i);
  assert.deepEqual(db.read(`transactions/${id}`)?.lines, lines, 'the refused amount change does not overwrite its saved labels');
});
