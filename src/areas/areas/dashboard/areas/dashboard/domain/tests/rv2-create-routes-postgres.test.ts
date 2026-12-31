/**
 * RV2 (#1322) against real migrated PostgreSQL, through the HTTP routes every posting screen and the API hub
 * use: POST /api/v1/transactions and POST /api/v1/transactions/batch-create. A hand-made entry sent with
 * `reversalEventId` (already undone) or `parentEventId` (corrects another entry) keeps neither: both are the
 * server's to set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTransactionRoutes, type TransactionRoutes } from './helpers/pgLedgerFixture';

describe('RV2 create routes drop server-owned entry fields (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `rv2r_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'rv2r-owner';
  let routes: TransactionRoutes;

  // $50.00 in USD cents
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, date: '2026-10-18', description: id, currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: `${WS}_supplies`, amountCents: 5000 }, { accountId: `${WS}_bank`, amountCents: -5000 }], ...extra,
  });
  before(async () => { routes = await startTransactionRoutes(WS, OWNER, 'RV2 routes'); });
  after(async () => { await routes?.close(); });
  const post = (path: string, body: unknown) => routes.post(path, body);
  const stored = (id: string) => routes.stored(id);
  const forged = { reversalEventId: 'somebody-elses-reversal', parentEventId: 'somebody-elses-entry' };

  test('POST /transactions saves the entry without them', async () => {
    const id = `${WS}_one`;
    const res = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(id, forged) });
    assert.ok(res.status < 300, JSON.stringify(res));
    const saved = await stored(id);
    assert.ok(saved, 'entry saved');
    assert.equal(saved.reversalEventId, undefined, 'not born already reversed');
    assert.equal(saved.parentEventId, undefined, 'not tied to an entry it does not correct');
  });

  test('POST /transactions/batch-create saves every entry without them', async () => {
    const ids = [`${WS}_batch_a`, `${WS}_batch_b`];
    const res = await post('/api/v1/transactions/batch-create', { workspaceId: WS, transactions: ids.map(id => entry(id, forged)) });
    assert.ok(res.status < 300, JSON.stringify(res));
    for (const id of ids) {
      const saved = await stored(id);
      assert.ok(saved, `${id} saved`);
      assert.equal(saved.reversalEventId, undefined);
      assert.equal(saved.parentEventId, undefined);
    }
  });
});
