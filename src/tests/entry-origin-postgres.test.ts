/**
 * How each entry came in (docs/PLAN.md §20 step 1) on real PostgreSQL: the server writes the mark whatever the caller
 * sends, no edit can set, change or clear it, and it is right for a person, an API key, a bank line, an imported file,
 * a reversal and server work, in dollar, yen and dinar books, without crossing between two sets of books.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request } from 'express';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import type { Firestore } from '../server/db/firestore';
import { withRequestOrigin } from '../server/utils/entryOriginContext';
import { ledgerCreate } from '../server/services/ledgerDoor';
import { computeAuditEntryHash } from '../lib/auditHashChain';
import type { EntryOrigin } from '../lib/entryOrigin';

describe('how an entry came in (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(5).toString('hex');
  const books = { USD: `origin_usd_${tag}`, JPY: `origin_jpy_${tag}`, KWD: `origin_kwd_${tag}` };
  const OWNER = `origin-owner-${tag}`;
  const person = { uid: OWNER, email: 'owner@example.test', aal: 'aal1' };
  let db: Firestore;

  const run = async (ws: string, name: string, input: Record<string, unknown>, user: Record<string, unknown> = person) => {
    const definition = commandRegistry.get(name);
    assert.ok(definition, `${name} is registered`);
    const url = `/api/v1/commands/${name}`;
    const req = { method: 'POST', url, originalUrl: url, headers: {}, params: {}, query: {}, body: { workspaceId: ws, input }, user } as unknown as Request;
    // as the app does for every request (requestContext.ts)
    const result = await withRequestOrigin(() => user as never, () => runRegisteredCommand(req, { definition, workspaceId: ws, input }, { getDb: () => db }));
    assert.ok(result.ok, `${name}: ${JSON.stringify(result)}`);
    return result;
  };
  const stored = async (id: string) => (await db.collection('transactions').doc(id).get()).data() as (Record<string, unknown> & { entryOrigin?: EntryOrigin });
  const forged = { entryOrigin: { via: 'system', app: 'somebody else' } };
  const entry = (ws: string, id: string, currency = 'USD', extra: Record<string, unknown> = {}) => ({
    id: `${ws}_${id}`, workspaceId: ws, date: '2026-10-18', description: id, currency, exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: `${ws}_supplies`, amountCents: 5000 }, { accountId: `${ws}_bank`, amountCents: -5000 }], ...extra,
  });
  const bankLine = async (ws: string, id: string) => db.collection('bankLines').doc(`${ws}_${id}`).set({
    workspaceId: ws, uid: OWNER, accountId: `${ws}_bank`, date: '2026-10-19', description: 'Craft fair stall', amountCents: -5000, status: 'pending', source: 'plaid',
  });

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    db = (await import('../server/db/firestore')).getDb();
    for (const [currency, ws] of Object.entries(books)) {
      await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: currency, currency, timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' } });
      await db.collection('chartAccounts').doc(`${ws}_bank`).set({ workspaceId: ws, name: 'Checking', type: 'asset', category: 'Cash' });
      await db.collection('chartAccounts').doc(`${ws}_supplies`).set({ workspaceId: ws, name: 'Supplies', type: 'expense', category: 'Expense' });
    }
  });

  after(async () => {
    if (!db) return;
    for (const ws of Object.values(books)) {
      for (const table of ['auditLogs', 'outboxEvents', 'bankLines', 'transactions', 'chartAccounts']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      }
      await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    }
  });

  test('a person and an API key, whatever the caller sends', async () => {
    const ws = books.USD;
    await run(ws, 'journal.create', { transaction: entry(ws, 'typed', 'USD', forged) });
    assert.deepEqual((await stored(`${ws}_typed`)).entryOrigin, { via: 'person', command: 'journal.create' });
    await run(ws, 'journal.bulk', { workspaceId: ws, transactions: [entry(ws, 'bulk', 'USD', forged)] });
    assert.deepEqual((await stored(`${ws}_bulk`)).entryOrigin, { via: 'person', command: 'journal.bulk' });
    await run(ws, 'journal.create', { transaction: entry(ws, 'key', 'USD', forged) },
      { ...person, developerWorkspaceId: ws, usedApiKeyId: 'key-1', apiKeyName: 'Till', scopes: ['write:transactions'] });
    assert.deepEqual((await stored(`${ws}_key`)).entryOrigin, { via: 'api', app: 'Till', command: 'journal.create' });
    // the history names the way in too, inside the part its hash covers
    const logs = (await db.collection('auditLogs').where('entityId', '==', `${ws}_key`).get()).docs.map(d => d.data() as Parameters<typeof computeAuditEntryHash>[0] & { seq: number; prevHash: string; entryHash: string; details: { entryOrigin?: EntryOrigin } });
    assert.ok(logs.length > 0);
    for (const log of logs) {
      assert.equal(log.details.entryOrigin?.app, 'Till');
      assert.equal(computeAuditEntryHash(log, log.seq, log.prevHash), log.entryHash);
      assert.notEqual(computeAuditEntryHash({ ...log, details: { ...log.details, entryOrigin: { via: 'person' } } }, log.seq, log.prevHash), log.entryHash);
    }
  });

  test('no edit sets, changes or clears it', async () => {
    const ws = books.USD; const id = `${ws}_edited`;
    await run(ws, 'journal.create', { transaction: entry(ws, 'edited') });
    const first = (await stored(id)).entryOrigin;
    await run(ws, 'journal.edit', { id, partialUpdate: { ...forged, 'entryOrigin.via': 'import', notes: 'checked' } });
    let now = await stored(id);
    assert.equal(now.notes, 'checked');
    assert.deepEqual(now.entryOrigin, first);
    await run(ws, 'journal.edit', { id, transaction: { ...now, ...forged, id, description: 'rewritten' } });
    now = await stored(id);
    assert.equal(now.description, 'rewritten');
    assert.deepEqual(now.entryOrigin, first);
  });

  test('a file brought in reads as an import; a statement line names the line', async () => {
    const ws = books.USD;
    await run(ws, 'journal.bulk', { workspaceId: ws, transactions: [entry(ws, 'qb', 'USD', { metadata: { importedFrom: 'quickbooks' } })] });
    assert.equal((await stored(`${ws}_qb`)).entryOrigin?.via, 'import');
    await bankLine(ws, 'recon');
    await run(ws, 'reconciliations.reconcile', { workspaceId: ws, operations: [
      { type: 'createTransaction', id: `${ws}_matched`, data: entry(ws, 'matched') },
      { type: 'updateBankLine', id: `${ws}_recon`, data: { status: 'matched', matchedTransactionId: `${ws}_matched` } },
    ] });
    assert.deepEqual((await stored(`${ws}_matched`)).entryOrigin,
      { via: 'bank_line', command: 'reconciliations.reconcile', from: { kind: 'bankLine', id: `${ws}_recon` } });
  });

  for (const [currency, ws] of Object.entries(books)) {
    test(`a bank line taken in ${currency} books names its own line, and the amounts are untouched`, async () => {
      await bankLine(ws, 'line');
      await run(ws, 'reconciliations.banklinesplit', { id: `${ws}_line`, splits: [{ accountId: `${ws}_supplies`, amountCents: 5000 }] });
      const line = (await db.collection('bankLines').doc(`${ws}_line`).get()).data() as { matchedTransactionId: string };
      const saved = await stored(line.matchedTransactionId);
      assert.equal(saved.workspaceId, ws);
      assert.deepEqual(saved.entryOrigin, { via: 'bank_line', command: 'reconciliations.banklinesplit', from: { kind: 'bankLine', id: `${ws}_line` } });
      assert.deepEqual((saved.lines as { amountCents: number }[]).map(l => l.amountCents).sort((a, b) => a - b), [-5000, 5000]);
    });
  }

  test('requests at the same time never take each other\'s mark', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => {
      const ws = i % 2 ? books.USD : books.KWD;
      const user = i % 2 ? person : { ...person, developerWorkspaceId: ws, usedApiKeyId: 'key-2', apiKeyName: 'Shop', scopes: ['write:transactions'] };
      return run(ws, 'journal.create', { transaction: entry(ws, `at_once_${i}`, i % 2 ? 'USD' : 'KWD') }, user);
    }));
    for (let i = 0; i < 8; i += 1) {
      const ws = i % 2 ? books.USD : books.KWD;
      assert.equal((await stored(`${ws}_at_once_${i}`)).entryOrigin?.via, i % 2 ? 'person' : 'api');
    }
  });

  test('a reversal is marked by who reversed it; work with nobody signed in is the system\'s', async () => {
    const ws = books.USD;
    await run(ws, 'journal.create', { transaction: entry(ws, 'undo') });
    await run(ws, 'journal.reverse', { id: `${ws}_undo`, reversalDate: '2026-10-25', reason: 'Wrong account' });
    const reversal = await stored(String((await stored(`${ws}_undo`)).reversalEventId));
    assert.deepEqual(reversal.entryOrigin, { via: 'person', command: 'journal.reverse' });
    await db.runTransaction(async t => { ledgerCreate(t, db.collection('transactions').doc(`${ws}_job`), entry(ws, 'job') as never); });
    assert.deepEqual((await stored(`${ws}_job`)).entryOrigin, { via: 'system' });
  });
});
