/**
 * BUG-12 (#1671) on real PostgreSQL: a home-currency correction is refused when the business moved to another
 * home currency, has a bank, or has a live online payment service; preview and save both refuse and nothing changes.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { workspaceCorrectCurrencyCommand } from '../server/commands/correctCurrency';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';

const url = process.env.LF_TEST_DATABASE_URL;
type Row = Record<string, unknown>;
const TABLES = ['transactions', 'invoices', 'customers', 'chartAccounts', 'banks', 'integrationConnections', 'auditLogs'];

describe('BUG-12 home-currency correction blockers on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  before(() => { db = new Firestore({ connectionString: url, max: 6 }); });
  after(async () => {
    for (const table of TABLES) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  async function books(over: Row = {}) {
    const id = `b1-${randomUUID()}`; const owner = `${id}-owner`;
    made.push(id);
    const put = (table: string, name: string, row: Row) => db.doc(`${table}/${id}-${name}`).set({ id: `${id}-${name}`, workspaceId: id, ...row });
    await db.doc(`workspaces/${id}`).set({ uid: owner, name: 'Moved Boat Repair', members: [owner], roles: { [owner]: 'owner' }, currency: 'USD', ...over });
    const read = async (table: string, name: string) => (await db.doc(`${table}/${id}-${name}`).get()).data() as Row;
    const invocation = (input: Row) => ({ definition: workspaceCorrectCurrencyCommand as never, workspaceId: id, input });
    const correct = (input: Row = { from: 'USD', to: 'EUR' }) => runRegisteredCommand(syntheticReq(owner, randomUUID(), input), invocation(input), { getDb: () => db });
    const look = (input: Row = { from: 'USD', to: 'EUR' }) => previewCommand(syntheticReq(owner, randomUUID(), input), invocation(input), { getDb: () => db });
    const home = async () => ((await db.doc(`workspaces/${id}`).get()).data() as Row).currency;
    return { id, put, read, correct, look, home };
  }

  const cases: Array<[string, string[], (b: Awaited<ReturnType<typeof books>>) => Promise<unknown>]> = [
    ['books that already moved to another home currency', ['moved'], async b => {
      await db.doc(`workspaces/${b.id}`).update({ movedTo: { currency: 'EUR', date: '2026-01-01' } });
    }],
    ['a connected bank', ['bank'], b => b.put('banks', 'x', { name: 'Checking', currency: 'USD' })],
    ['a live online payment service', ['online'], b => b.put('integrationConnections', 'x', { provider: 'stripe', status: 'connected' })],
  ];
  for (const [what, blockers, add] of cases) test(`refused with ${what}, on preview and save, with nothing changed`, async () => {
    const b = await books();
    await add(b);
    const looked = await b.look();
    assert.ok(!looked.ok, JSON.stringify(looked));
    assert.equal(looked.status, 409);
    assert.deepEqual((looked.details as { blockers: string[] }).blockers.sort(), blockers.sort());
    const saved = await b.correct();
    assert.ok(!saved.ok, JSON.stringify(saved));
    assert.equal(saved.status, 409);
    if (saved.details) assert.deepEqual((saved.details as { blockers: string[] }).blockers.sort(), blockers.sort());
    else assert.equal(saved.code, 'BOOKS_MOVED');
    assert.equal(await b.home(), 'USD');
  });

  test('a disconnected online payment service does not block the correction', async () => {
    const b = await books();
    await b.put('integrationConnections', 'x', { provider: 'stripe', status: 'disconnected' });
    const outcome = await b.correct();
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.equal(await b.home(), 'EUR');
  });
});
