/** PR-029 / #1322 BU1: source lineage is not editable journal-batch data. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, it, type TestContext } from 'node:test';
import pg from 'pg';
import { describePostgresEs256 } from './helpers/es256LiveHarness';
import { makeApiKey } from './helpers/secHarness';
import { dryRunRules } from '../lib/rulesEngine';
import { changedRuleFields } from '../hooks/useAutoRules';
import type { AutoRule, Transaction } from '../types';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { batchWrites } from '../server/services/ledgerBatchUpdate';

const tables = ['transactions', 'invoices', 'customers', 'chartAccounts', 'auditLogs', 'outboxEvents', 'notifications', 'numberingSeries', 'idempotencyKeys', 'periodBalances', 'repostQueue'];
describePostgresEs256('PR-029 persisted batch lineage authority', 'pr029pg', [
  ['cash', '1000', 'Cash', 'Asset', 'Cash'], ['ar', '1100', 'Accounts Receivable', 'Asset', 'Receivables'], ['sales', '4000', 'Sales', 'Revenue', 'Revenue'],
], [...tables, 'apiKeys'], getCtx => {
  afterEach(flushScheduledOutboxDrains);
  async function setup(t: TestContext) {
    const f = getCtx();
    const id = `${f.wsA}_${randomUUID().slice(0, 8)}`;
    const account = (key: string) => `${f.wsA}_${key}`;
    await f.db.doc(`workspaces/${f.wsA}`).update({ defaultAccountMappings: { cash: account('cash'), ar: account('ar'), revenue: account('sales') } });
    await f.db.doc(`customers/${id}`).set({ workspaceId: f.wsA, name: 'Buyer' });
    const input = { id, customerId: id, customerName: 'Buyer', number: id, currency: TEST_CURRENCY, amountCents: 50000, date: '2026-10-01', status: 'sent',
      items: [{ id: 'line', description: 'Service', quantity: 1, rateCents: 50000, amountCents: 50000, accountId: account('sales') }] };
    const posted = await f.call('POST', '/api/v1/commands/invoice.create', f.tokens.bookkeeperA, { workspaceId: f.wsA, input: { invoice: input } });
    assert.equal(posted.status, 200, posted.text);
    await flushScheduledOutboxDrains();
    const reader = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await reader.connect(); t.after(() => reader.end());
    const original = (await reader.query('SELECT id,data FROM public.transactions WHERE workspace_id=$1 AND data->\'metadata\'->>\'invoiceId\'=$2 AND data->\'metadata\'->>\'type\'=\'invoice-accrual\'', [f.wsA, id])).rows[0];
    assert.ok(original, 'fixture must really post a linked accrual');
    const manualId = `${id}_manual`;
    await f.db.doc(`transactions/${manualId}`).set({ workspaceId: f.wsA, uid: f.uids.bookkeeperA, date: '2026-10-01', description: 'Manual control', currency: TEST_CURRENCY, status: 'completed', totalAmountCents: 1000,
      lines: [{ accountId: account('cash'), amountCents: 1000 }, { accountId: account('sales'), amountCents: -1000 }] });
    const key = await makeApiKey(f.db, `lf_id_${f.wsA}_${randomUUID().slice(0, 8)}`, f.wsA, f.uids.bookkeeperA, ['write:transactions']);
    const snapshot = async () => {
      // A preceding successful command schedules detached outbox delivery. Compare
      // settled states, not an in-flight delivery against its completed record.
      // Keep the outbox in the snapshot so refused writes cannot hide new events.
      await flushScheduledOutboxDrains();
      const state: Record<string, unknown> = {};
      for (const table of tables) state[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id=ANY($1::text[]) ORDER BY id`, [[f.wsA, f.wsB]])).rows;
      return state;
    };
    const batch = (door: 'command' | 'legacy', updates: unknown[], token: string | null = f.tokens.bookkeeperA, workspaceId = f.wsA) => f.call('POST',
      door === 'command' ? '/api/v1/commands/journal.batchupdate' : '/api/v1/transactions/batch', token ?? undefined,
      door === 'command' ? { workspaceId, input: { updates } } : { workspaceId, updates });
    const net = async () => Number((await reader.query('SELECT coalesce(sum((l->>\'amountCents\')::numeric),0) AS n FROM public.transactions t CROSS JOIN LATERAL jsonb_array_elements(t.data->\'lines\') l WHERE t.workspace_id=$1 AND l->>\'accountId\'=$2 AND t.data->\'metadata\'->>\'invoiceId\'=$3 AND coalesce(t.data->>\'status\',\'\') NOT IN (\'void\',\'draft\',\'failed\')', [f.wsA, account('ar'), id])).rows[0].n);
    return { ...f, id, original, manualId, key, snapshot, batch, net, reader };
  }
  for (const door of ['command', 'legacy'] as const) {
    it(`${door}: applying a setNotes rule saves the generated batch without replacing source metadata`, async t => {
      const f = await setup(t);
      const before = { ...f.original.data, id: f.original.id } as Transaction;
      const lineage = structuredClone(before.metadata);
      const rule: AutoRule = { id: `${f.id}_rule`, workspaceId: f.wsA, uid: f.uids.bookkeeperA,
        name: 'Annotate issued invoice accrual', isActive: true, confidence: 1, isHardened: true, createdAt: '2026-10-01T00:00:00.000Z',
        condition: { descriptionContains: before.description }, action: { setNotes: 'בדיקה / rule note', descriptionSuffix: ' [rule-reviewed]' } };
      const dry = dryRunRules([rule], [before], { workspaceId: f.wsA, currency: TEST_CURRENCY, accounts: [] });
      assert.deepEqual(dry.errors, []);
      assert.equal(dry.matches.length, 1);
      // This is the actual producer + diff helper used by applyToExisting,
      // not a hand-written top-level-notes payload that could miss the bug.
      const data = changedRuleFields(before, dry.matches[0].txModified);
      const result = await f.batch(door, [{ id: before.id, data }]);
      assert.equal(result.status, 200, result.text);
      const saved = (await f.reader.query('SELECT data FROM public.transactions WHERE id=$1', [before.id])).rows[0].data as Transaction;
      assert.equal(saved.notes, 'בדיקה / rule note');
      assert.equal(saved.description, `${before.description} [rule-reviewed]`, 'the other annotation in the same batch must persist too');
      assert.equal(Object.hasOwn(data, 'metadata'), false);
      assert.deepEqual(saved.metadata, lineage, 'source/reversal ownership is unchanged');
      assert.deepEqual(saved.lines, before.lines);
      assert.equal(saved.totalAmountCents, before.totalAmountCents);
      assert.equal(saved.currency, TEST_CURRENCY);
      assert.equal(await f.net(), 50000);
      const snapshot = await f.snapshot();
      const forged = await f.batch(door, [{ id: before.id, data: { metadata: { notes: 'not a back door', invoiceId: '' } } }]);
      assert.equal(forged.status, 400, forged.text);
      assert.deepEqual(await f.snapshot(), snapshot, 'safe rule notes do not reopen arbitrary metadata writes');
    });

    it(`${door}: sessions and scoped keys cannot detach, impersonate or forge a source posting; ordinary flags remain editable`, async t => {
      const f = await setup(t);
      const before = await f.snapshot();
      for (const token of [f.tokens.bookkeeperA, f.key]) {
        for (const data of [{ metadata: {} }, { metadata: null }, { metadata: { invoiceId: f.id, type: 'manual' } }]) {
          const result = await f.batch(door, [{ id: f.manualId, data: { description: 'must roll back' } }, { id: f.original.id, data }], token);
          assert.equal(result.status, 400, result.text);
          assert.deepEqual(await f.snapshot(), before, 'whole batch, lineage, journals, audit and outbox unchanged');
        }
        const forge = await f.batch(door, [{ id: f.manualId, data: { metadata: { invoiceId: f.id, isReversal: true, reversesTxId: f.original.id } } }], token);
        assert.equal(forge.status, 400, forge.text);
        assert.deepEqual(await f.snapshot(), before);
      }
      for (const [token, ws, status] of [[f.tokens.viewerA, f.wsA, 403], [f.tokens.ownerB, f.wsA, 403], [f.tokens.ownerA, f.wsB, 403], [null, f.wsA, 401]] as const) {
        const result = await f.batch(door, [{ id: f.manualId, data: { isReviewed: true } }], token, ws);
        // f.call does not inject a token. Explicit null above becomes unsigned.
        assert.equal(result.status, status, result.text);
        assert.deepEqual(await f.snapshot(), before);
      }
      const rewrite = await f.batch(door, [{ id: f.original.id, data: { lines: f.original.data.lines } }]);
      assert.equal(rewrite.status, 400, rewrite.text);
      assert.deepEqual(await f.snapshot(), before, 'the original source-linked line guard remains effective');
      // Document-linked review flags are intentionally allowed; this is not a blanket edit ban.
      const allowed = await f.batch(door, [{ id: f.original.id, data: { isReviewed: true } }, { id: f.manualId, data: { description: 'Permitted description', notes: 'Permitted note' } }], f.key);
      assert.equal(allowed.status, 200, allowed.text);
      assert.equal((await f.reader.query('SELECT data FROM public.transactions WHERE id=$1', [f.original.id])).rows[0].data.isReviewed, true);
      const manual = (await f.reader.query('SELECT data FROM public.transactions WHERE id=$1', [f.manualId])).rows[0].data;
      assert.equal(manual.description, 'Permitted description');
      assert.equal(manual.notes, 'Permitted note');
      assert.equal(await f.net(), 50000);
      // The document still finds its original accrual. A no-amount-change edit cannot double AR.
      const edit = await f.call('POST', '/api/v1/commands/invoice.update', f.tokens.bookkeeperA, { workspaceId: f.wsA, input: { id: f.id, data: { description: 'Ordinary invoice edit' } } });
      assert.equal(edit.status, 200, edit.text);
      assert.equal(await f.net(), 50000, 'AR stays 50000, not 100000');
    });
  }
  it('the service itself refuses metadata, not only HTTP schema/preview checks', async t => {
    const f = await setup(t);
    const before = await f.snapshot();
    await assert.rejects(batchWrites(f.db, { workspaceId: f.wsA, uid: f.uids.bookkeeperA }, [{ id: f.original.id, data: { metadata: {} } }]), { status: 400 });
    assert.deepEqual(await f.snapshot(), before);
  });
});
