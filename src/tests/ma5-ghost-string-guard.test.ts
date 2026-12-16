/** OPEN-442: JSON strings that PostgreSQL casts as true must not evade the posted-entry balance guard. */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';

const url = process.env.LF_TEST_DATABASE_URL;
describe('OPEN-442 real database ghost metadata guard', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_ma5_${crypto.randomBytes(4).toString('hex')}`;
  let db: Firestore;
  before(() => {
    process.env.DATABASE_URL = url!;
    db = new Firestore({ connectionString: url, max: 2 });
  });
  after(async () => {
    if (!db) return;
    await db.pool.query('delete from public.transactions where workspace_id = $1', [ws]);
    await db.terminate();
  });

  for (const [value, id] of [['true', 'truth'], ['yes', 'yes'], ['1', 'one']] as const) {
    test(`metadata.isGhost string ${JSON.stringify(value)} is rejected before the unbalanced entry can be saved`, async () => {
      await assert.rejects(db.collection('transactions').doc(`${ws}_${id}`).set({
        workspaceId: ws, date: '2026-12-01', status: 'completed', type: 'actual', currency: 'USD',
        totalAmountCents: 100_000,
        lines: [{ accountId: 'debit', amountCents: 100_000 }, { accountId: 'credit', amountCents: -1 }],
        metadata: { isGhost: value },
      }), /metadata\.isGhost must be a JSON boolean/);
    });
  }
});
